import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  applyScripts,
  createDatabase,
  createPersistenceHandle,
  pgErrorCode,
  type DatabaseConnection,
} from '@sdris/database';
import { newEntityId, timestampFromDate, type Result } from '@sdris/shared-kernel';
import { createInvestigationService } from '../../application/investigation-service';
import { FakeIdentity } from '../../application/test-identity.spec';
import { DrizzleAuditWriter } from '../persistence/drizzle-audit-writer';
import { DrizzleInvestigationRepository } from '../persistence/drizzle-investigation-repository';
import { PersistenceTransactionScope } from '../persistence/persistence-transaction-scope';
import { checkCredentialIsolation } from './activation';
import { captureBaseline, findUnauditedRows } from './completeness';
import { fenceStatements, runStatements, verifyFence, type FenceConfig } from './fence';
import {
  isolationRules,
  isRejectedByAccessRules,
  releaseRestoredTarget,
  releaseRules,
  type RestoreReleaseSteps,
} from './restore-isolation';

/**
 * S0-06 WP-05, specification 6.3.1 and 6.5 item 21: restore and PITR isolation on real PostgreSQL.
 *
 * The restore target is a SEPARATE PostgreSQL server (a disposable container on a loopback port, never the address the
 * applications use) started with access rules from a file outside its data directory. An "older state" with a
 * legacy LOGIN role, its password and its write grants is restored into it. Every connection result below is the real
 * answer of that server. The test needs the docker CLI; without it the suite FAILS, it is not skipped.
 */
const migrations = path.resolve(__dirname, '../../../../../infrastructure/database/migrations');
const ADMIN = 'recovery_admin';
const ADMIN_PASSWORD = 'restore-admin-secret';
const LEGACY = 'restore_legacy';
const LEGACY_PASSWORD = 'restored-legacy-secret';
const WRITER = 'restore_writer';
const WRITER_PASSWORD = 'restore-writer-secret';
const OWNER = 'restore_owner';
const RULES = '/etc/restore/pg_hba.conf';

const docker = (args: string[], input?: string): string =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    ...(input === undefined ? {} : { input }),
  }).trim();

describe('WP-05 restore and PITR isolation (SI-10) on a separate restore server', () => {
  const name = `sdris-wp05-restore-${randomBytes(4).toString('hex')}`;
  const database = `sdris_test_restore_${randomBytes(3).toString('hex')}`;
  let port = '';
  let admin: DatabaseConnection;
  let config: FenceConfig;
  const urlFor = (user: string, password: string, application?: string) =>
    `postgresql://${user}:${password}@127.0.0.1:${port}/${database}${application ? `?application_name=${application}` : ''}`;
  const connect = (user: string, password: string, application?: string) =>
    createDatabase(urlFor(user, password, application), { max: 3 });
  const tryConnect = async (user: string, password: string, application?: string) => {
    const connection = connect(user, password, application);
    try {
      await connection.pool.query('select 1');
      return { ok: true as const };
    } catch (error) {
      return {
        ok: false as const,
        error,
        rules: isRejectedByAccessRules(error),
        code: pgErrorCode(error),
      };
    } finally {
      await connection.close().catch(() => undefined);
    }
  };
  const writeRules = async (text: string) => {
    docker(['exec', '-i', name, 'sh', '-c', `cat > ${RULES}`], text);
    await admin.pool.query('select pg_reload_conf()');
    await sleep(500);
  };
  const currentRules = () => docker(['exec', name, 'cat', RULES]);
  const handle = () => createPersistenceHandle(admin);
  const count = async (table: string) =>
    (await admin.pool.query(`select count(*)::int as n from investigation.${table}`)).rows[0]
      .n as number;

  before(async () => {
    const script = `mkdir -p /etc/restore && cat > ${RULES} <<'RULES_EOF'\n${isolationRules(ADMIN)}RULES_EOF\nchmod 644 ${RULES} && exec docker-entrypoint.sh postgres -c hba_file=${RULES}`;
    docker([
      'run',
      '-d',
      '--name',
      name,
      '-e',
      `POSTGRES_USER=${ADMIN}`,
      '-e',
      `POSTGRES_PASSWORD=${ADMIN_PASSWORD}`,
      '-e',
      `POSTGRES_DB=${database}`,
      '-p',
      '127.0.0.1::5432',
      '--entrypoint',
      'sh',
      'postgres:16',
      '-c',
      script,
    ]);
    port = docker(['port', name, '5432/tcp']).split('\n')[0]!.split(':').pop()!;
    admin = connect(ADMIN, ADMIN_PASSWORD);
    for (let attempt = 0; ; attempt += 1) {
      try {
        await admin.pool.query('select 1');
        break;
      } catch (error) {
        if (attempt > 90) throw error;
        await sleep(500);
      }
    }
    // The "older state" that a restore brings back: the schema, a legacy LOGIN role with its password and write grants.
    await applyScripts(admin.pool, 'migration', migrations);
    await admin.pool.query(`create role ${LEGACY} login password '${LEGACY_PASSWORD}'`);
    await admin.pool.query(`grant usage on schema investigation to ${LEGACY}`);
    await admin.pool.query(`grant all on all tables in schema investigation to ${LEGACY}`);
    config = {
      writerRole: WRITER,
      ownerRole: OWNER,
      legacyLoginRoles: [LEGACY],
      documentedBypassRoles: [ADMIN],
    };
  });
  after(async () => {
    await admin?.close().catch(() => undefined);
    try {
      docker(['rm', '-f', name]);
    } catch {
      // nothing left to remove
    }
  });

  it('the restored catalogue really has a usable legacy login (so a rejection is not a restored role setting)', async () => {
    const row = (
      await admin.pool.query('select rolcanlogin from pg_roles where rolname = $1', [LEGACY])
    ).rows[0];
    assert.equal(row.rolcanlogin, true);
    assert.equal(currentRules(), isolationRules(ADMIN).trimEnd());
  });

  it('(a) during the isolated window a legacy reconnect and an application process, worker, scheduled job and pool are all rejected by the access rules', async () => {
    const before = await count('uut');
    const callers: Array<[string, () => Promise<Awaited<ReturnType<typeof tryConnect>>>]> = [
      ['a legacy reconnect', () => tryConnect(LEGACY, LEGACY_PASSWORD)],
      ['an application process', () => tryConnect(LEGACY, LEGACY_PASSWORD, 'sdris-api')],
      ['a worker', () => tryConnect(LEGACY, LEGACY_PASSWORD, 'worker')],
      ['a scheduled job', () => tryConnect(LEGACY, LEGACY_PASSWORD, 'nightly-job')],
      [
        'the audited writer name (it does not exist yet)',
        () => tryConnect(WRITER, WRITER_PASSWORD, 'sdris-api'),
      ],
    ];
    for (const [label, call] of callers) {
      const result = await call();
      assert.equal(result.ok, false, label);
      assert.equal(
        result.ok === false && result.rules,
        true,
        `${label}: rejected by the access rules, not by a role setting`,
      );
    }
    // a connection pool: every pooled connection is rejected at the same layer
    const pool = connect(LEGACY, LEGACY_PASSWORD, 'pool');
    try {
      const outcomes = await Promise.allSettled([1, 2, 3].map(() => pool.pool.query('select 1')));
      assert.ok(
        outcomes.every((o) => o.status === 'rejected' && isRejectedByAccessRules(o.reason)),
      );
    } finally {
      await pool.close().catch(() => undefined);
    }
    // only the recovery administrator connects
    assert.equal((await tryConnect(ADMIN, ADMIN_PASSWORD)).ok, true);
    assert.equal(await count('uut'), before, 'no row appeared');
  });

  /** A real Unix-socket connection made by another OS user in the restore host, as an unauthorized local process would. */
  const viaSocket = (osUser: string, role: string, password?: string) => {
    try {
      docker([
        'exec',
        '-u',
        osUser,
        ...(password ? ['-e', `PGPASSWORD=${password}`] : []),
        name,
        'psql',
        '-h',
        '/var/run/postgresql',
        '-U',
        role,
        '-d',
        database,
        '-Atc',
        'select 1',
      ]);
      return { ok: true as const, message: '' };
    } catch (error) {
      const text = String((error as { stderr?: unknown }).stderr ?? error);
      return { ok: false as const, message: text };
    }
  };

  it('regression (finding 1): Unix-socket connections are not trusted: only the recovery administrator, with a password, during isolation', () => {
    assert.ok(!/^local\s+all\s+all\s+trust/m.test(isolationRules(ADMIN)));
    assert.ok(
      !/^local\s+all\s+all\s+trust/m.test(
        releaseRules({ recoveryAdmin: ADMIN, writerRole: WRITER }),
      ),
    );
    for (const osUser of ['postgres', 'nobody']) {
      // restored legacy credentials, with and without the password, from a process that shares the socket directory
      for (const password of [LEGACY_PASSWORD, undefined]) {
        const r = viaSocket(osUser, LEGACY, password);
        assert.equal(r.ok, false, `${osUser} as the legacy role`);
        assert.match(r.message, /pg_hba\.conf rejects connection/);
      }
      // impersonating the administrator without the password does not work
      const impersonation = viaSocket(osUser, ADMIN);
      assert.equal(impersonation.ok, false, `${osUser} as the administrator without a password`);
      // the administrator with the password does
      assert.equal(
        viaSocket(osUser, ADMIN, ADMIN_PASSWORD).ok,
        true,
        `${osUser} as the administrator with the password`,
      );
    }
  });

  it('(b) sessions pointed at the old address never reach the restored target', async () => {
    await admin.pool.query('create table investigation.restore_only_marker (id int)');
    const old = createDatabase(
      process.env.DATABASE_URL ?? 'postgresql://sdris_local:sdris_local@localhost:5432/sdris_local',
      { max: 1 },
    );
    try {
      const outcome = await old.pool.query('select * from investigation.restore_only_marker').then(
        () => 'reached',
        (error: unknown) => pgErrorCode(error) ?? 'other',
      );
      assert.notEqual(outcome, 'reached');
      const listening = (await old.pool.query('show port')).rows[0].port as string;
      assert.notEqual(listening, port, 'the restore target is not on the application address');
    } finally {
      await old.close().catch(() => undefined);
    }
  });

  const credentialsOk = () =>
    checkCredentialIsolation({
      writerRole: WRITER,
      writerCredential: WRITER_PASSWORD,
      deployments: [
        {
          name: 'legacy-build',
          legacy: true,
          configuration: { DATABASE_URL: urlFor(LEGACY, LEGACY_PASSWORD) },
        },
      ],
    });
  const stepsFor = (over: Partial<RestoreReleaseSteps> = {}): RestoreReleaseSteps => ({
    isolationInForce: async () => {
      const probe = await tryConnect(LEGACY, LEGACY_PASSWORD, 'probe');
      return !probe.ok && probe.rules;
    },
    reestablishFence: async () => {
      await runStatements(handle(), fenceStatements(config));
      await admin.pool.query(`alter role ${WRITER} password '${WRITER_PASSWORD}'`);
    },
    verifyFence: () => verifyFence(handle(), config),
    checkCredentialIsolation: credentialsOk,
    releaseToWriter: () => writeRules(releaseRules({ recoveryAdmin: ADMIN, writerRole: WRITER })),
    isolate: () => writeRules(isolationRules(ADMIN)),
    verifyLegacyStillRefused: async () =>
      !(await tryConnect(LEGACY, LEGACY_PASSWORD, 'post-release')).ok,
    ...over,
  });

  it('(c) F1 not re-established: the target stays isolated, no writer is released (WRITE HOLD)', async () => {
    const outcome = await releaseRestoredTarget(
      stepsFor({ reestablishFence: async () => undefined }),
    );
    assert.equal(outcome.state, 'WRITE_HOLD');
    assert.match(outcome.state === 'WRITE_HOLD' ? outcome.reason : '', /effective-privilege/);
    assert.equal(currentRules(), isolationRules(ADMIN).trimEnd());
    const legacy = await tryConnect(LEGACY, LEGACY_PASSWORD);
    assert.ok(!legacy.ok && legacy.rules);
  });

  it('(c) F1 re-established but credential isolation not demonstrated: still isolated, WRITE HOLD', async () => {
    const leaked = () =>
      checkCredentialIsolation({
        writerRole: WRITER,
        writerCredential: WRITER_PASSWORD,
        deployments: [
          {
            name: 'legacy-build',
            legacy: true,
            configuration: { DATABASE_URL: urlFor(WRITER, WRITER_PASSWORD) },
          },
        ],
      });
    const outcome = await releaseRestoredTarget(stepsFor({ checkCredentialIsolation: leaked }));
    assert.equal(outcome.state, 'WRITE_HOLD');
    assert.equal(currentRules(), isolationRules(ADMIN).trimEnd());
    const writer = await tryConnect(WRITER, WRITER_PASSWORD);
    assert.ok(!writer.ok && writer.rules, 'the writer is not released either');
  });

  it('(d) after F1 is re-established and verified only the audited writer is released, and the positive control passes', async () => {
    const outcome = await releaseRestoredTarget(stepsFor());
    assert.deepEqual(outcome, { state: 'RELEASED' });
    assert.equal(
      currentRules(),
      releaseRules({ recoveryAdmin: ADMIN, writerRole: WRITER }).trimEnd(),
    );
    // release does not bring back an unrestricted local path (finding 1)
    assert.ok(!/^local\s+all\s+all\s+trust/m.test(currentRules()));
    assert.equal(viaSocket('nobody', LEGACY, LEGACY_PASSWORD).ok, false);
    assert.equal(viaSocket('nobody', ADMIN).ok, false);
    assert.equal(
      viaSocket('nobody', WRITER, WRITER_PASSWORD).ok,
      false,
      'the writer connects over TCP only',
    );
    const writerConnection = connect(WRITER, WRITER_PASSWORD, 'sdris-api');
    try {
      const identity = new FakeIdentity();
      const ctx = identity.context();
      const writerHandle = createPersistenceHandle(writerConnection);
      const service = createInvestigationService({
        actorResolver: identity.resolver,
        securityLog: { record: () => undefined },
        repository: new DrizzleInvestigationRepository(writerHandle),
        transactions: new PersistenceTransactionScope(writerHandle),
        audit: new DrizzleAuditWriter(writerHandle),
        source: 'test',
        now: () => {
          const t = timestampFromDate(new Date());
          if (!t.ok) throw new Error('clock');
          return t.value;
        },
        newId: newEntityId,
      });
      const must = <T>(r: Result<T, unknown>): T => {
        assert.ok(r.ok, JSON.stringify(r));
        return r.value;
      };
      const u = must(await service.registerUut(ctx, {}));
      const a = must(await service.registerTestAttempt(ctx, { uutId: u.id, stage: 'IST' }));
      const c = must(await service.openCase(ctx, { uut: { entityType: 'UUT', id: u.id } }));
      must(
        await service.linkAttempt(ctx, {
          caseId: c.id,
          attemptId: a.id,
          role: 'RETEST',
          expectedVersion: 1,
        }),
      );
      assert.equal(await count('audit_record'), 4, 'visible to the recovery administrator');
    } finally {
      await writerConnection.close();
    }
  });

  it('(e) a legacy reconnect after verification and release fails: at the access rules, and at login or 42501 when only F1 is left', async () => {
    const atRules = await tryConnect(LEGACY, LEGACY_PASSWORD, 'redeployed-build');
    assert.ok(!atRules.ok && atRules.rules);
    // lift the access-rule restriction for the legacy role on purpose, to show F1 holds by itself
    await writeRules(
      releaseRules({ recoveryAdmin: ADMIN, writerRole: WRITER, extraRoles: [LEGACY] }),
    );
    try {
      const atLogin = await tryConnect(LEGACY, LEGACY_PASSWORD, 'redeployed-build');
      assert.ok(!atLogin.ok);
      assert.equal(!atLogin.ok && atLogin.rules, false, 'not the access rules this time');
      assert.equal(!atLogin.ok && atLogin.code, '28000', 'the role is not permitted to log in');
    } finally {
      await writeRules(releaseRules({ recoveryAdmin: ADMIN, writerRole: WRITER }));
    }
  });

  it('re-isolation failure after a release failure, on the real server: the exposure is reported, then really closed', async () => {
    // an unfenced restored role stands for a legacy deployment that F1 has not (yet) covered
    const stray = 'restore_unfenced';
    await admin.pool.query(`create role ${stray} login password 'stray-secret'`);
    const probeStray = async () => {
      const r = await tryConnect(stray, 'stray-secret');
      return !r.ok && r.rules;
    };
    try {
      const failing = await releaseRestoredTarget(
        stepsFor({
          // the release (wrongly) admits the unfenced role, so the legacy refusal check fails
          releaseToWriter: () =>
            writeRules(
              releaseRules({ recoveryAdmin: ADMIN, writerRole: WRITER, extraRoles: [stray] }),
            ),
          verifyLegacyStillRefused: async () => !(await tryConnect(stray, 'stray-secret')).ok,
          isolationInForce: async () => probeStray(),
          isolate: async () => {
            throw new Error('re-isolation failed on the host');
          },
        }),
      );
      assert.equal(failing.state, 'WRITE_HOLD');
      assert.ok(failing.state === 'WRITE_HOLD' && failing.isolationVerified === false);
      // the behaviour behind the report: the unfenced role really connects
      assert.equal(
        (await tryConnect(stray, 'stray-secret')).ok,
        true,
        'the target really is exposed',
      );
      // the same sequence with a working re-isolation is verified by a real probe
      const recovered = await releaseRestoredTarget(
        stepsFor({
          releaseToWriter: () =>
            writeRules(
              releaseRules({ recoveryAdmin: ADMIN, writerRole: WRITER, extraRoles: [stray] }),
            ),
          verifyLegacyStillRefused: async () => !(await tryConnect(stray, 'stray-secret')).ok,
          isolationInForce: async () => probeStray(),
        }),
      );
      assert.ok(recovered.state === 'WRITE_HOLD' && recovered.isolationVerified === true);
      assert.equal((await tryConnect(stray, 'stray-secret')).ok, false, 'really isolated again');
      assert.equal(currentRules(), isolationRules(ADMIN).trimEnd());
    } finally {
      await writeRules(isolationRules(ADMIN));
      await admin.pool.query(`drop role if exists ${stray}`);
    }
  });

  it('(f) isolation withdrawn before F1 is verified: the legacy reconnect is the failure; the procedure refuses, re-isolates and detects the write', async () => {
    // a fresh restore of the older state: legacy LOGIN is back, with its write grants and the old ownership
    await admin.pool.query(`alter role ${LEGACY} login`);
    await admin.pool.query(`grant all on all tables in schema investigation to ${LEGACY}`);
    const baseline = await captureBaseline(handle());
    await writeRules(
      'local all all trust\nhost all all 0.0.0.0/0 scram-sha-256\nhost all all ::/0 scram-sha-256\n',
    );
    const exposure = connect(LEGACY, LEGACY_PASSWORD, 'redeployed-s0-05-build');
    const rogue = newEntityId<'UUT'>();
    try {
      await exposure.pool.query(
        `insert into investigation.uut (id, created_at) values ('${rogue}', now())`,
      );
    } finally {
      await exposure.close();
    }
    assert.equal(
      (
        await admin.pool.query('select count(*)::int as n from investigation.uut where id = $1', [
          rogue,
        ])
      ).rows[0].n,
      1,
      'the exposure is real: an unaudited legacy write succeeded',
    );
    const outcome = await releaseRestoredTarget(
      stepsFor({
        reestablishFence: async () => {
          throw new Error('F1 must not run without isolation');
        },
      }),
    );
    assert.equal(outcome.state, 'WRITE_HOLD');
    assert.match(
      outcome.state === 'WRITE_HOLD' ? outcome.reason : '',
      /isolation was not in force/,
    );
    assert.equal(
      currentRules(),
      isolationRules(ADMIN).trimEnd(),
      'the procedure re-applied the isolation',
    );
    const after = await tryConnect(LEGACY, LEGACY_PASSWORD);
    assert.ok(!after.ok && after.rules);
    assert.deepEqual(
      (await findUnauditedRows(handle(), baseline)).uuts,
      [rogue],
      'the completeness query detects it',
    );
  });
});
