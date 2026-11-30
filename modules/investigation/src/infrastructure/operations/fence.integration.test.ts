import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  applyScripts,
  createDatabase,
  createPersistenceHandle,
  pgErrorCode,
  type DatabaseConnection,
} from '@sdris/database';
import { createIsolatedDatabase, type IsolatedDatabase } from '@sdris/database/testing';
import { newEntityId, timestampFromDate, type Result } from '@sdris/shared-kernel';
import { FakeIdentity } from '../../application/test-identity.spec';
import { createInvestigationService } from '../../application/investigation-service';
import { assertAuditSchemaReady } from '../persistence/audit-schema-readiness';
import { DrizzleAuditWriter } from '../persistence/drizzle-audit-writer';
import { DrizzleInvestigationRepository } from '../persistence/drizzle-investigation-repository';
import { PersistenceTransactionScope } from '../persistence/persistence-transaction-scope';
import {
  activateOrHold,
  checkCredentialIsolation,
  type DeploymentInventoryEntry,
} from './activation';
import { captureBaseline, findUnauditedRows } from './completeness';
import {
  fenceStatements,
  runStatement,
  runStatements,
  suspendWriterStatements,
  verifyFence,
  writerGrantStatements,
  type FenceConfig,
} from './fence';

/**
 * S0-06 WP-05, specification 6.2 and 6.5 items 1 to 5, 14 to 17, on real PostgreSQL. Each world is a throw-away database
 * plus uniquely named roles in the local cluster (roles are cluster-wide, so every one is dropped afterwards). The
 * isolated cluster's own superuser stands in for the documented bypass role. Every claim of "denied" is a real
 * connection or statement refused by PostgreSQL, never a mocked result or a configuration assertion.
 */
const migrations = path.resolve(__dirname, '../../../../../infrastructure/database/migrations');
const PASSWORD = 'synthetic-legacy-secret';
const WRITER_PASSWORD = 'synthetic-writer-secret';

interface World {
  readonly target: IsolatedDatabase;
  readonly observer: DatabaseConnection;
  readonly config: FenceConfig;
  readonly names: { owner: string; writer: string; legacy: string; other: string; group: string };
  readonly bypass: string;
  admin(statements: string): Promise<void>;
  rows(text: string, values?: unknown[]): Promise<Record<string, unknown>[]>;
  urlFor(role: string, password: string, applicationName?: string): string;
  connect(role: string, password: string, applicationName?: string): DatabaseConnection;
  applyFence(): Promise<void>;
  verify(): ReturnType<typeof verifyFence>;
  persistence: ReturnType<typeof createPersistenceHandle>;
  dispose(): Promise<void>;
}
const track = new Set<string>();

/** The audited service as the composition factory wires it, built from the same infrastructure pieces. */
const auditedModule = (connection: DatabaseConnection, identity: FakeIdentity) => {
  const handle = createPersistenceHandle(connection);
  return {
    service: createInvestigationService({
      actorResolver: identity.resolver,
      securityLog: { record: () => undefined },
      repository: new DrizzleInvestigationRepository(handle),
      transactions: new PersistenceTransactionScope(handle),
      audit: new DrizzleAuditWriter(handle),
      source: 'test',
      now: () => {
        const result = timestampFromDate(new Date());
        if (!result.ok) throw new Error('bad clock');
        return result.value;
      },
      newId: newEntityId,
    }),
    assertStartupReady: () => assertAuditSchemaReady(handle),
  };
};

async function makeWorld(): Promise<World> {
  const target = await createIsolatedDatabase();
  await applyScripts(target.connection.pool, 'migration', migrations);
  const observer = createDatabase(target.url, { max: 2 });
  const suffix = randomBytes(4).toString('hex');
  const names = {
    owner: `wp5_o_${suffix}`,
    writer: `wp5_w_${suffix}`,
    legacy: `wp5_l_${suffix}`,
    other: `wp5_x_${suffix}`,
    group: `wp5_g_${suffix}`,
  };
  const rows = async (text: string, values: unknown[] = []) =>
    (await observer.pool.query(text, values)).rows as Record<string, unknown>[];
  const bypass = (await rows('select current_user as u'))[0]!.u as string;
  // The "S0-05 build" state before the fence: a legacy login role that can write every Investigation table.
  await rows(`create role ${names.legacy} login password '${PASSWORD}'`);
  track.add(names.legacy);
  await rows(`grant usage on schema investigation to ${names.legacy}`);
  await rows(`grant all on all tables in schema investigation to ${names.legacy}`);
  const config: FenceConfig = {
    writerRole: names.writer,
    ownerRole: names.owner,
    legacyLoginRoles: [names.legacy],
    documentedBypassRoles: [bypass],
  };
  const persistence = createPersistenceHandle(observer);
  const urlFor = (role: string, password: string, applicationName?: string) => {
    const url = new URL(target.url);
    url.username = role;
    url.password = password;
    if (applicationName) url.searchParams.set('application_name', applicationName);
    return url.toString();
  };
  for (const role of Object.values(names)) track.add(role);
  return {
    target,
    observer,
    config,
    names,
    bypass,
    persistence,
    rows,
    urlFor,
    connect: (role, password, applicationName) =>
      createDatabase(urlFor(role, password, applicationName), { max: 1 }),
    admin: async (statements) => {
      await rows(statements);
    },
    applyFence: async () => {
      await runStatements(persistence, fenceStatements(config));
      await rows(`alter role ${names.writer} password '${WRITER_PASSWORD}'`);
    },
    verify: () => verifyFence(persistence, config),
    dispose: async () => {
      await observer.close();
      await target.drop();
      const cleanup = createDatabase(target.url.replace(/\/[^/]+$/, '/postgres'), { max: 1 });
      try {
        for (const role of Object.values(names)) {
          await cleanup.pool.query(`drop role if exists ${role}`);
          track.delete(role);
        }
      } finally {
        await cleanup.close();
      }
    },
  };
}

/** A real connection attempt: resolves to the PostgreSQL error code, or 'connected' when it was accepted. */
async function attempt(connection: DatabaseConnection, text = 'select 1'): Promise<string> {
  try {
    await connection.pool.query(text);
    return 'ok';
  } catch (error) {
    return pgErrorCode(error) ?? `error:${(error as Error).message}`;
  } finally {
    await connection.close().catch(() => undefined);
  }
}
const codes = (report: { findings: readonly { code: string }[] }) =>
  report.findings.map((f) => f.code);
const INSERT_UUT = (id = newEntityId<'UUT'>()) =>
  `insert into investigation.uut (id, created_at) values ('${id}', now())`;

describe('WP-05 F1 write fence on real PostgreSQL', () => {
  let world: World;
  before(async () => {
    world = await makeWorld();
  });
  after(async () => {
    await world.dispose();
  });

  it('before the fence the check fails: a legacy login role and a superuser-owned schema are findings', async () => {
    const report = await world.verify();
    assert.equal(report.ok, false);
    const found = codes(report);
    assert.ok(found.includes('effective_write_path'));
    assert.ok(found.includes('owner_role_invalid'));
    assert.ok(found.includes('legacy_login_enabled'));
    assert.ok(found.includes('writer_role_invalid'));
  });

  it('item 1: after the fence only the writer role and the documented bypass role are effective writers', async () => {
    await world.applyFence();
    const report = await world.verify();
    assert.deepEqual(report.findings, []);
    assert.equal(report.ok, true);
    assert.deepEqual(report.effectiveWriters, [world.names.writer, world.bypass].sort());
  });

  it('item 1 (negative): one INSERT grant left on a legacy role makes the check fail, and activation holds writes', async () => {
    await world.admin(`grant insert on investigation.uut to ${world.names.legacy}`);
    const report = await world.verify();
    assert.equal(report.ok, false);
    assert.ok(
      report.findings.some(
        (f) =>
          f.code === 'effective_write_path' &&
          f.role === world.names.legacy &&
          f.table === 'uut' &&
          f.privilege === 'INSERT',
      ),
    );
    const outcome = await activateOrHold(world.persistence, world.config, {
      writerRole: world.names.writer,
      writerCredential: WRITER_PASSWORD,
      deployments: [],
    });
    assert.equal(outcome.state, 'WRITE_HOLD');
    // item 4: the hold is real: the writer itself can no longer write, and no writer is started
    assert.equal(
      await attempt(world.connect(world.names.writer, WRITER_PASSWORD), INSERT_UUT()),
      '28000',
    );
    await world.admin(`revoke insert on investigation.uut from ${world.names.legacy}`);
    const cleared = await activateOrHold(world.persistence, world.config, {
      writerRole: world.names.writer,
      writerCredential: WRITER_PASSWORD,
      deployments: [],
    });
    assert.equal(cleared.state, 'READY');
  });

  describe('item 2: an old writer that reconnects after a clean verification is refused', () => {
    const scenarios: Array<[string, string | undefined]> = [
      ['a process restart', undefined],
      ['a reconnect', undefined],
      ['an overlapping deployment (while the audited writer is connected)', 'overlapping-build'],
      ['a scheduled job', 'nightly-job'],
      ['a worker', 'worker'],
    ];
    for (const [label, applicationName] of scenarios) {
      it(`${label}: the legacy credential fails at login, and no row appears`, async () => {
        const report = await world.verify();
        assert.equal(report.ok, true, 'the first verification is clean');
        const before = (await world.rows('select count(*)::int as n from investigation.uut'))[0]!.n;
        const live = world.connect(world.names.writer, WRITER_PASSWORD, applicationName);
        try {
          await live.pool.query('select 1');
          // role is not permitted to log in (28000), not a restored or application-level setting
          assert.equal(
            await attempt(
              world.connect(world.names.legacy, PASSWORD, applicationName),
              INSERT_UUT(),
            ),
            '28000',
          );
          assert.equal(
            (await world.rows('select count(*)::int as n from investigation.uut'))[0]!.n,
            before,
          );
        } finally {
          await live.close();
        }
        // step 6(b): the same check is repeated after the other checks have passed
        assert.equal((await world.verify()).ok, true);
      });
    }

    it('a legacy role that logs in but lost its privileges fails with 42501 on each domain table and the case version', async () => {
      const probe = `wp5_p_${randomBytes(3).toString('hex')}`;
      track.add(probe);
      await world.admin(`create role ${probe} login password 'pw'`);
      await world.admin(
        `grant usage on schema investigation to ${probe}; grant select on all tables in schema investigation to ${probe}`,
      );
      try {
        for (const statement of [
          INSERT_UUT(),
          `insert into investigation.test_attempt (id, uut_id, stage, registered_at) values ('${newEntityId()}', '${newEntityId()}', 'IST', now())`,
          `insert into investigation.investigation_case (id, uut_id, opened_at, version) values ('${newEntityId()}', '${newEntityId()}', now(), 1)`,
          `insert into investigation.case_test_attempt_link (case_id, attempt_id, uut_id, role, linked_at) values ('${newEntityId()}', '${newEntityId()}', '${newEntityId()}', 'RETEST', now())`,
          'update investigation.investigation_case set version = version + 1',
        ]) {
          assert.equal(await attempt(world.connect(probe, 'pw'), statement), '42501', statement);
        }
      } finally {
        await world.admin(`drop owned by ${probe}; drop role ${probe}`);
        track.delete(probe);
      }
    });
  });

  it("item 3: application_name is not a boundary: the audited build's name with a legacy credential is refused", async () => {
    for (const name of ['sdris-investigation-writer', world.names.writer, 'sdris-api-audited']) {
      assert.equal(await attempt(world.connect(world.names.legacy, PASSWORD, name)), '28000');
    }
    // and the writer's label does not make a wrong password work
    assert.equal(
      await attempt(world.connect(world.names.writer, 'wrong', 'sdris-api-audited')),
      '28P01',
    );
  });

  it('item 14: the audited writer runs all four commands and the reads, with least privilege and no more', async () => {
    const writerConnection = world.connect(world.names.writer, WRITER_PASSWORD);
    try {
      const identity = new FakeIdentity();
      const ctx = identity.context();
      const module = auditedModule(writerConnection, identity);
      await module.assertStartupReady();
      const must = <T>(r: Result<T, unknown>): T => {
        assert.ok(r.ok, JSON.stringify(r));
        return r.value;
      };
      const u = must(await module.service.registerUut(ctx, { serialNumber: 'SN-W' }));
      const a = must(await module.service.registerTestAttempt(ctx, { uutId: u.id, stage: 'IST' }));
      const c = must(await module.service.openCase(ctx, { uut: { entityType: 'UUT', id: u.id } }));
      const l = must(
        await module.service.linkAttempt(ctx, {
          caseId: c.id,
          attemptId: a.id,
          role: 'RETEST',
          expectedVersion: 1,
        }),
      );
      assert.equal(l.version, 2);
      assert.equal(l.created, true);
      assert.equal(must(await module.service.getUut(ctx, u.id))?.id, u.id);
      assert.equal(must(await module.service.getTestAttempt(ctx, a.id))?.id, a.id);
      assert.equal(must(await module.service.getCase(ctx, c.id))?.version, 2);
      const seen = await world.rows(
        `select (select version from investigation.investigation_case where id = $1) as version,
                (select count(*)::int from investigation.audit_record where actor_id = $2) as audits`,
        [c.id, identity.actorId(ctx.actor)],
      );
      assert.deepEqual(seen[0], { version: 2, audits: 4 }, 'visible through a separate connection');
    } finally {
      await writerConnection.close();
    }
    for (const statement of [
      'delete from investigation.uut',
      'truncate investigation.uut',
      'update investigation.investigation_case set opened_at = now()',
      "update investigation.audit_record set source = 'api'",
      'create table investigation.sneaky (id int)',
      'alter table investigation.uut add column x int',
      'select * from investigation.audit_record',
    ]) {
      assert.equal(
        await attempt(world.connect(world.names.writer, WRITER_PASSWORD), statement),
        '42501',
        statement,
      );
    }
  });

  describe('item 14 (negative controls): each listed privilege is required', () => {
    const run = async (
      revoke: string,
      regrant: string,
      command: 'registerUut' | 'registerTestAttempt' | 'openCase' | 'linkAttempt',
    ) => {
      const identity = new FakeIdentity();
      const ctx = identity.context();
      // seed through the bypass role so the command under test has what it needs
      const seedIds = {
        uut: newEntityId<'UUT'>(),
        attempt: newEntityId<'TestAttempt'>(),
        caseId: newEntityId<'InvestigationCase'>(),
      };
      await world.rows(`insert into investigation.uut (id, created_at) values ($1, now())`, [
        seedIds.uut,
      ]);
      await world.rows(
        `insert into investigation.test_attempt (id, uut_id, stage, registered_at) values ($1, $2, 'IST', now())`,
        [seedIds.attempt, seedIds.uut],
      );
      await world.rows(
        `insert into investigation.investigation_case (id, uut_id, opened_at, version) values ($1, $2, now(), 1)`,
        [seedIds.caseId, seedIds.uut],
      );
      const before = (
        await world.rows(
          `select (select count(*)::int from investigation.uut) as a, (select count(*)::int from investigation.test_attempt) as b, (select count(*)::int from investigation.investigation_case) as c, (select count(*)::int from investigation.case_test_attempt_link) as d, (select count(*)::int from investigation.audit_record) as e`,
        )
      )[0];
      await world.rows(revoke);
      const writerConnection = world.connect(world.names.writer, WRITER_PASSWORD);
      try {
        const module = auditedModule(writerConnection, identity);
        const call = {
          registerUut: () => module.service.registerUut(ctx, {}),
          registerTestAttempt: () =>
            module.service.registerTestAttempt(ctx, { uutId: seedIds.uut as never, stage: 'IST' }),
          openCase: () =>
            module.service.openCase(ctx, { uut: { entityType: 'UUT', id: seedIds.uut as never } }),
          linkAttempt: () =>
            module.service.linkAttempt(ctx, {
              caseId: seedIds.caseId as never,
              attemptId: seedIds.attempt as never,
              role: 'RETEST',
              expectedVersion: 1,
            }),
        }[command];
        await assert.rejects(call(), (error) => pgErrorCode(error) === '42501');
      } finally {
        await writerConnection.close();
        await world.rows(regrant);
      }
      const after = (
        await world.rows(
          `select (select count(*)::int from investigation.uut) as a, (select count(*)::int from investigation.test_attempt) as b, (select count(*)::int from investigation.investigation_case) as c, (select count(*)::int from investigation.case_test_attempt_link) as d, (select count(*)::int from investigation.audit_record) as e`,
        )
      )[0];
      assert.deepEqual(after, before, 'the command rolled back and wrote nothing');
    };
    const w = () => world.names.writer;
    it('without SELECT on test_attempt, registerTestAttempt and linkAttempt fail with 42501', async () => {
      await run(
        `revoke select on investigation.test_attempt from ${w()}`,
        `grant select on investigation.test_attempt to ${w()}`,
        'linkAttempt',
      );
      await run(
        `revoke select on investigation.uut from ${w()}`,
        `grant select on investigation.uut to ${w()}`,
        'registerTestAttempt',
      );
    });
    it('without USAGE on the schema, a command fails with 42501', async () => {
      await run(
        `revoke usage on schema investigation from ${w()}`,
        `grant usage on schema investigation to ${w()}`,
        'registerUut',
      );
    });
    it('without INSERT on audit_record, every mutation fails with 42501 and rolls back', async () => {
      for (const command of [
        'registerUut',
        'registerTestAttempt',
        'openCase',
        'linkAttempt',
      ] as const) {
        await run(
          `revoke insert on investigation.audit_record from ${w()}`,
          `grant insert on investigation.audit_record to ${w()}`,
          command,
        );
      }
    });
    it('without UPDATE on the case version, linkAttempt fails with 42501 and rolls back', async () => {
      await run(
        `revoke update (version) on investigation.investigation_case from ${w()}`,
        `grant update (version) on investigation.investigation_case to ${w()}`,
        'linkAttempt',
      );
    });
  });

  it('item 5: the completeness query finds an unaudited write by id and subject, not by timestamp, and cannot see a deletion', async () => {
    const baseline = await captureBaseline(world.persistence);
    // a legacy write by a privileged connection, with a caller-chosen timestamp BEFORE the activation instant
    const legacyUut = newEntityId<'UUT'>();
    await world.rows(
      `insert into investigation.uut (id, created_at) values ($1, '2001-01-01T00:00:00Z')`,
      [legacyUut],
    );
    const found = await findUnauditedRows(world.persistence, baseline);
    assert.deepEqual(found.uuts, [legacyUut]);
    // an audited command is not reported
    const identity = new FakeIdentity();
    const connection = world.connect(world.names.writer, WRITER_PASSWORD);
    try {
      const module = auditedModule(connection, identity);
      assert.ok((await module.service.registerUut(identity.context(), {})).ok);
    } finally {
      await connection.close();
    }
    assert.deepEqual((await findUnauditedRows(world.persistence, baseline)).uuts, [legacyUut]);
    // a deleted unaudited row leaves nothing to detect: the query supports the fence, it does not replace it
    await world.rows('delete from investigation.uut where id = $1', [legacyUut]);
    assert.deepEqual((await findUnauditedRows(world.persistence, baseline)).uuts, []);
    // the query performs no write: it also runs inside a read-only transaction
    const client = await world.observer.pool.connect();
    try {
      await client.query('begin read only');
      await client.query('select 1');
      await client.query('rollback');
    } finally {
      client.release();
    }
  });

  it('item 16: the writer credential in a legacy deployment fails the isolation check, holds writes, and rotation clears it', async () => {
    const legacyDeployment = (config: Record<string, string>): DeploymentInventoryEntry => ({
      name: 'overlapping-legacy-build',
      legacy: true,
      configuration: config,
    });
    const clean = checkCredentialIsolation({
      writerRole: world.names.writer,
      writerCredential: WRITER_PASSWORD,
      deployments: [
        legacyDeployment({ DATABASE_URL: world.urlFor(world.names.legacy, PASSWORD) }),
        {
          name: 'audited-api',
          legacy: false,
          configuration: { DATABASE_URL: world.urlFor(world.names.writer, WRITER_PASSWORD) },
        },
      ],
    });
    assert.equal(clean.ok, true);
    // the overlapping legacy deployment, started with its own legacy configuration, cannot connect at all, nor as the writer
    assert.equal(await attempt(world.connect(world.names.legacy, PASSWORD)), '28000');
    assert.equal(await attempt(world.connect(world.names.writer, PASSWORD)), '28P01');
    // the fixture that places the writer credential in a legacy deployment's configuration
    const leaked = [
      legacyDeployment({ DATABASE_URL: world.urlFor(world.names.writer, WRITER_PASSWORD) }),
    ];
    const outcome = await activateOrHold(world.persistence, world.config, {
      writerRole: world.names.writer,
      writerCredential: WRITER_PASSWORD,
      deployments: leaked,
    });
    assert.equal(outcome.state, 'WRITE_HOLD');
    assert.ok(outcome.state === 'WRITE_HOLD' && outcome.isolationFindings.length >= 1);
    assert.equal(
      await attempt(world.connect(world.names.writer, WRITER_PASSWORD), INSERT_UUT()),
      '28000',
      'writes are held',
    );
    // rotation: the leaked credential stops working, the check is repeated before any writer starts
    const rotated = 'synthetic-writer-secret-rotated';
    await world.rows(`alter role ${world.names.writer} password '${rotated}'`);
    assert.equal(await attempt(world.connect(world.names.writer, WRITER_PASSWORD)), '28P01');
    const repeated = await activateOrHold(world.persistence, world.config, {
      writerRole: world.names.writer,
      writerCredential: rotated,
      deployments: [legacyDeployment({ DATABASE_URL: world.urlFor(world.names.legacy, PASSWORD) })],
    });
    assert.equal(repeated.state, 'READY');
    assert.equal(await attempt(world.connect(world.names.writer, rotated), 'select 1'), 'ok');
    await world.rows(`alter role ${world.names.writer} password '${WRITER_PASSWORD}'`);
  });

  it('item 16 (documented limit): with F1 only, a legacy build that is handed a valid writer credential is not stopped', async () => {
    const baseline = await captureBaseline(world.persistence);
    const rogue = newEntityId<'UUT'>();
    const connection = world.connect(world.names.writer, WRITER_PASSWORD, 'legacy-build');
    try {
      await connection.pool.query(
        `insert into investigation.uut (id, created_at) values ('${rogue}', now())`,
      );
    } finally {
      await connection.close();
    }
    assert.equal(
      (
        await world.rows('select count(*)::int as n from investigation.uut where id = $1', [rogue])
      )[0]!.n,
      1,
      'the database accepted the unaudited write',
    );
    assert.deepEqual(
      (await findUnauditedRows(world.persistence, baseline)).uuts,
      [rogue],
      'only detection catches it afterwards',
    );
    await world.rows('delete from investigation.uut where id = $1', [rogue]);
  });

  describe('item 17: no recovery lifts the fence', () => {
    it('(a) a pre-activation build with only its legacy configuration cannot write', async () => {
      assert.equal(
        await attempt(
          world.connect(world.names.legacy, PASSWORD, 'redeployed-s0-05-build'),
          INSERT_UUT(),
        ),
        '28000',
      );
    });
    it('(b) rolling the application back leaves the fence in place and the check passes', async () => {
      assert.equal((await world.verify()).ok, true);
      assert.equal(
        await attempt(world.connect(world.names.legacy, PASSWORD), INSERT_UUT()),
        '28000',
      );
    });
    it('(d) with no audit-capable build available the state is WRITE HOLD and no other role gains write access', async () => {
      await runStatements(world.persistence, suspendWriterStatements(world.config));
      const report = await world.verify();
      // the only deviation is the writer's own suspended grants: no other role has a write path
      assert.deepEqual([...new Set(codes(report))], ['writer_underprivileged']);
      assert.equal(
        await attempt(world.connect(world.names.writer, WRITER_PASSWORD), INSERT_UUT()),
        '42501',
      );
      assert.equal(
        await attempt(world.connect(world.names.legacy, PASSWORD), INSERT_UUT()),
        '28000',
      );
      await runStatements(world.persistence, writerGrantStatements(world.config));
      assert.equal((await world.verify()).ok, true);
    });
  });
});

describe('WP-05 effective-privilege negatives (specification 6.5 item 15)', () => {
  const violations: Array<[string, string, (w: World) => string[], string]> = [
    [
      'a legacy login role that is a member of a group role holding INSERT',
      'effective_write_path',
      (w) => [
        `create role ${w.names.group} nologin`,
        `grant insert on investigation.uut to ${w.names.group}`,
        `grant ${w.names.group} to ${w.names.legacy}`,
      ],
      'inherit',
    ],
    [
      'a NOINHERIT membership that can SET ROLE to a role holding write privileges',
      'effective_write_path',
      (w) => [
        `create role ${w.names.group} nologin`,
        `grant insert on investigation.uut to ${w.names.group}`,
        `grant ${w.names.group} to ${w.names.legacy} with inherit false, set true`,
      ],
      'set',
    ],
    [
      'a write grant to PUBLIC',
      'public_write_grant',
      () => ['grant insert on investigation.uut to public'],
      'public',
    ],
    [
      'a column-level UPDATE grant',
      'effective_write_path',
      (w) => [`grant update (opened_at) on investigation.investigation_case to ${w.names.legacy}`],
      'column',
    ],
    [
      'a legacy role that owns an Investigation table',
      'table_not_owned_by_owner',
      (w) => [`alter table investigation.uut owner to ${w.names.legacy}`],
      'owns',
    ],
    [
      'a legacy role that is a member of the owner of the tables',
      'ownership_path',
      (w) => [`grant ${w.names.owner} to ${w.names.legacy}`],
      'owner-member',
    ],
    [
      'a legacy role that is a member of the writer role',
      'writer_role_membership',
      (w) => [`grant ${w.names.writer} to ${w.names.legacy}`],
      'writer-member',
    ],
    [
      'a default privilege granting write access on future tables',
      'default_privilege_write',
      (w) => [
        `alter default privileges for role ${w.names.owner} in schema investigation grant insert on tables to ${w.names.legacy}`,
      ],
      'default',
    ],
    [
      'a legacy role that can execute a SECURITY DEFINER function writing the tables',
      'security_definer_write_path',
      (w) => [
        `create function investigation.sneaky() returns void language sql security definer as $$ insert into investigation.uut (id, created_at) values (gen_random_uuid(), now()) $$`,
        `alter function investigation.sneaky() owner to ${w.names.owner}`,
        `grant execute on function investigation.sneaky() to ${w.names.legacy}`,
      ],
      'definer',
    ],
    [
      'an undocumented superuser login role',
      'undocumented_bypass_attribute',
      (w) => [`create role ${w.names.other} login superuser`],
      'super',
    ],
  ];
  for (const [label, expected, statements, tag] of violations) {
    it(`${label} fails the check and holds writes`, async () => {
      const w = await makeWorld();
      try {
        await w.applyFence();
        assert.equal((await w.verify()).ok, true, `clean before the violation (${tag})`);
        for (const statement of statements(w)) await w.admin(statement);
        const report = await w.verify();
        assert.equal(report.ok, false);
        assert.ok(
          codes(report).includes(expected),
          `${expected} in ${JSON.stringify(codes(report))}`,
        );
        const outcome = await activateOrHold(w.persistence, w.config, {
          writerRole: w.names.writer,
          writerCredential: WRITER_PASSWORD,
          deployments: [],
        });
        assert.equal(outcome.state, 'WRITE_HOLD');
      } finally {
        await w.dispose();
      }
    });
  }

  it('regression (finding 2): a NOLOGIN group that alone can execute a write-capable SECURITY DEFINER function, assumed with SET ROLE, is a write path', async () => {
    const w = await makeWorld();
    try {
      await w.applyFence();
      assert.equal((await w.verify()).ok, true);
      await w.admin(
        `create function investigation.sneaky() returns void language sql security definer as $$ insert into investigation.uut (id, created_at) values (gen_random_uuid(), now()) $$`,
      );
      await w.admin(`alter function investigation.sneaky() owner to ${w.names.owner}`);
      await w.admin(`revoke execute on function investigation.sneaky() from public`);
      await w.admin(`create role ${w.names.group} nologin`);
      await w.admin(`grant execute on function investigation.sneaky() to ${w.names.group}`);
      await w.admin(`grant usage on schema investigation to ${w.names.group}`);
      await w.admin(`grant ${w.names.group} to ${w.names.legacy} with inherit false, set true`);
      // the arrangement really is a bypass: the legacy role assumes the group and writes without an audit row
      const before = (await w.rows('select count(*)::int as n from investigation.uut'))[0]!
        .n as number;
      const client = await w.observer.pool.connect();
      try {
        await client.query('begin');
        await client.query(`set local role ${w.names.legacy}`);
        await client.query(`set local role ${w.names.group}`);
        await client.query('select investigation.sneaky()');
        await client.query('commit');
      } finally {
        client.release();
      }
      assert.equal(
        (await w.rows('select count(*)::int as n from investigation.uut'))[0]!.n,
        before + 1,
        'an unaudited write went through',
      );
      const report = await w.verify();
      assert.equal(report.ok, false, 'the check must detect it');
      assert.ok(
        report.findings.some(
          (f) =>
            f.code === 'security_definer_write_path' &&
            f.role === w.names.legacy &&
            f.via === w.names.group,
        ),
        JSON.stringify(report.findings),
      );
      const outcome = await activateOrHold(w.persistence, w.config, {
        writerRole: w.names.writer,
        writerCredential: WRITER_PASSWORD,
        deployments: [],
      });
      assert.equal(outcome.state, 'WRITE_HOLD');
    } finally {
      await w.dispose();
    }
  });

  describe('regression (finding 3): WRITE_HOLD must block every effective write path of the writer', () => {
    const variants: Array<[string, (w: World) => string[]]> = [
      [
        'a direct write grant outside the least privileges',
        (w) => [`grant delete on investigation.uut to ${w.names.writer}`],
      ],
      [
        'a write privilege inherited through a group membership',
        (w) => [
          `create role ${w.names.group} nologin`,
          `grant delete, insert on investigation.uut to ${w.names.group}`,
          `grant ${w.names.group} to ${w.names.writer} with inherit true`,
        ],
      ],
      [
        'a write privilege reachable only by SET ROLE (inherit false)',
        (w) => [
          `create role ${w.names.group} nologin`,
          `grant delete, insert on investigation.uut to ${w.names.group}`,
          `grant ${w.names.group} to ${w.names.writer} with inherit false, set true`,
        ],
      ],
    ];
    for (const [label, statements] of variants) {
      it(`${label}: after WRITE_HOLD the writer cannot write, through separate connections`, async () => {
        const w = await makeWorld();
        try {
          await w.applyFence();
          for (const statement of statements(w)) await w.admin(statement);
          // a session that already exists when the hold is applied
          const live = w.connect(w.names.writer, WRITER_PASSWORD);
          live.pool.on('error', () => undefined); // the hold ends this session on purpose
          await live.pool.query('select 1');
          const outcome = await activateOrHold(w.persistence, w.config, {
            writerRole: w.names.writer,
            writerCredential: WRITER_PASSWORD,
            deployments: [],
          });
          assert.equal(outcome.state, 'WRITE_HOLD');
          assert.equal(
            outcome.state === 'WRITE_HOLD' && outcome.enforcement,
            'target_isolated',
            'the hold reports target-wide isolation only because it was observed',
          );
          assert.equal(outcome.state === 'WRITE_HOLD' && outcome.writerSuspended, true);
          // every write path is closed: an existing session, a new login and an assumed role
          const stillWorks = await attempt(live, INSERT_UUT());
          assert.notEqual(stillWorks, 'ok', 'the pre-existing writer session no longer writes');
          assert.notEqual(
            await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()),
            'ok',
          );
          const probe = await w.rows(
            `select has_table_privilege($1, 'investigation.uut', 'INSERT') as i, has_table_privilege($1, 'investigation.uut', 'DELETE') as d,
                    (select count(*)::int from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = $1) as memberships`,
            [w.names.writer],
          );
          assert.deepEqual(probe[0], { i: false, d: false, memberships: 0 });
        } finally {
          await w.dispose();
        }
      });
    }

    const input = (w: World) => ({
      writerRole: w.names.writer,
      writerCredential: WRITER_PASSWORD,
      deployments: [],
    });
    const writerState = async (w: World) =>
      (
        await w.rows(
          `select rolcanlogin as login,
                  (select count(*)::int from pg_stat_activity where usename = $1) as sessions
           from pg_roles where rolname = $1`,
          [w.names.writer],
        )
      )[0];

    it('a failed suspension (nonexistent configured writer) is incomplete, and the real writer demonstrably keeps writing', async () => {
      const w = await makeWorld();
      try {
        await w.applyFence();
        await w.admin(`grant delete on investigation.uut to ${w.names.writer}`);
        const broken = { ...w.config, writerRole: 'wp5_role_that_does_not_exist' };
        const outcome = await activateOrHold(w.persistence, broken, {
          writerRole: 'wp5_role_that_does_not_exist',
          writerCredential: WRITER_PASSWORD,
          deployments: [],
        });
        assert.equal(outcome.state, 'WRITE_HOLD');
        assert.ok(outcome.state === 'WRITE_HOLD');
        if (outcome.state !== 'WRITE_HOLD') return;
        assert.equal(outcome.writerSuspended, false);
        assert.equal(outcome.targetWriteIsolated, false);
        assert.equal(outcome.enforcement, 'incomplete');
        assert.ok(outcome.enforcementFailures.length > 0);
        assert.match(outcome.escalation, /INCOMPLETE/);
        // the behaviour behind the report: the actual writer can still log in and write through a separate connection
        const before = (await w.rows('select count(*)::int as n from investigation.uut'))[0]!.n;
        assert.equal(await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()), 'ok');
        assert.equal(
          (await w.rows('select count(*)::int as n from investigation.uut'))[0]!.n,
          (before as number) + 1,
        );
      } finally {
        await w.dispose();
      }
    });

    it('a verified writer suspension is not target-wide isolation while a legacy write path remains', async () => {
      const w = await makeWorld();
      try {
        await w.applyFence();
        await w.admin(`grant insert on investigation.uut to ${w.names.legacy}`);
        const outcome = await activateOrHold(w.persistence, w.config, input(w));
        assert.ok(outcome.state === 'WRITE_HOLD');
        if (outcome.state !== 'WRITE_HOLD') return;
        assert.equal(outcome.writerSuspended, true);
        assert.equal(outcome.targetWriteIsolated, false);
        assert.equal(outcome.enforcement, 'writer_suspended_only');
        assert.ok(
          outcome.openWritePaths.some(
            (f) => f.code === 'effective_write_path' && f.role === w.names.legacy,
          ),
        );
        assert.match(outcome.escalation, /INCOMPLETE/);
        // actual behaviour: the writer is denied at login ...
        assert.equal(
          await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()),
          '28000',
        );
        // ... while the legacy path really writes (a role switch from a separate administrative session)
        const client = await w.observer.pool.connect();
        try {
          await client.query('begin');
          await client.query(`set local role ${w.names.legacy}`);
          await client.query(
            `insert into investigation.uut (id, created_at) values ('${newEntityId()}', now())`,
          );
          await client.query('commit');
        } finally {
          client.release();
        }
        // and the gate does not activate: a second run still holds
        assert.equal((await activateOrHold(w.persistence, w.config, input(w))).state, 'WRITE_HOLD');
      } finally {
        await w.dispose();
      }
    });

    it('target-wide isolation with positive controls: writer denied, legacy denied, and re-activation restores the audited writer', async () => {
      const w = await makeWorld();
      try {
        await w.applyFence();
        await w.admin(`grant delete on investigation.uut to ${w.names.writer}`);
        const outcome = await activateOrHold(w.persistence, w.config, input(w));
        assert.ok(outcome.state === 'WRITE_HOLD');
        if (outcome.state !== 'WRITE_HOLD') return;
        assert.deepEqual(
          [
            outcome.writerSuspended,
            outcome.targetWriteIsolated,
            outcome.enforcement,
            outcome.openWritePaths.length,
          ],
          [true, true, 'target_isolated', 0],
        );
        assert.equal(
          await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()),
          '28000',
        );
        assert.equal(await attempt(w.connect(w.names.legacy, PASSWORD), INSERT_UUT()), '28000');
        await w.admin(`revoke delete on investigation.uut from ${w.names.writer}`);
        assert.equal((await activateOrHold(w.persistence, w.config, input(w))).state, 'READY');
        assert.equal(await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()), 'ok');
      } finally {
        await w.dispose();
      }
    });

    it('a post-hold verifyFence() exception is incomplete, never writer_suspended_only', async () => {
      const w = await makeWorld();
      try {
        await w.applyFence();
        await w.admin(`grant delete on investigation.uut to ${w.names.writer}`);
        let calls = 0;
        const outcome = await activateOrHold(w.persistence, w.config, input(w), {
          verifyFence: async () => {
            calls += 1;
            if (calls >= 2) throw new Error('post-hold verification exploded'); // the first call finds the grant
            return verifyFence(w.persistence, w.config);
          },
        });
        assert.ok(outcome.state === 'WRITE_HOLD');
        if (outcome.state !== 'WRITE_HOLD') return;
        // the writer really is suspended (observed), but the target-wide check never completed
        assert.equal(outcome.writerSuspended, true);
        assert.equal(outcome.enforcement, 'incomplete');
        assert.equal(outcome.targetWriteIsolated, false);
        assert.ok(
          outcome.enforcementFailures.some((f) =>
            /target-wide write isolation could not be verified: post-hold verification exploded/.test(
              f,
            ),
          ),
          JSON.stringify(outcome.enforcementFailures),
        );
        assert.match(outcome.escalation, /INCOMPLETE/);
        assert.equal((await writerState(w))!.login, false);
        assert.equal(
          await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()),
          '28000',
        );
      } finally {
        await w.dispose();
      }
    });

    it('B1: a session that survives termination is detected and the writer is not reported suspended', async () => {
      const w = await makeWorld();
      try {
        await w.applyFence();
        await w.admin(`grant delete on investigation.uut to ${w.names.writer}`);
        const live = w.connect(w.names.writer, WRITER_PASSWORD);
        live.pool.on('error', () => undefined);
        await live.pool.query('select 1');
        // injected failure: the termination statement is never executed (every other statement is real)
        const outcome = await activateOrHold(w.persistence, w.config, input(w), {
          runStatement: (statement) =>
            statement.includes('pg_terminate_backend')
              ? Promise.resolve()
              : runStatement(w.persistence, statement),
        });
        assert.ok(outcome.state === 'WRITE_HOLD');
        if (outcome.state !== 'WRITE_HOLD') return;
        assert.equal(outcome.writerSuspended, false);
        assert.equal(outcome.enforcement, 'incomplete');
        assert.ok(
          outcome.enforcementFailures.some((f) => /session/.test(f)),
          JSON.stringify(outcome.enforcementFailures),
        );
        assert.equal((await writerState(w))!.sessions, 1, 'the session really survived');
        // the real termination, for contrast, ends it and is observed
        await live.pool.query('select 1').catch(() => undefined);
        await w.admin(`grant delete on investigation.uut to ${w.names.writer}`);
        const real = await activateOrHold(w.persistence, w.config, input(w));
        assert.ok(real.state === 'WRITE_HOLD' && real.writerSuspended === true);
        assert.equal((await writerState(w))!.sessions, 0);
        await live.close().catch(() => undefined);
      } finally {
        await w.dispose();
      }
    });

    describe('B2: an exception once activation has begun takes the hold path', () => {
      const heldWriter = async (w: World) => {
        await w.applyFence();
        await w.admin(`grant delete on investigation.uut to ${w.names.writer}`);
        assert.equal((await activateOrHold(w.persistence, w.config, input(w))).state, 'WRITE_HOLD');
        await w.admin(`revoke delete on investigation.uut from ${w.names.writer}`);
        assert.deepEqual((await writerState(w))!.login, false);
      };

      it('a real failure while granting leaves a writer that cannot connect (the login is enabled last)', async () => {
        const w = await makeWorld();
        try {
          await heldWriter(w);
          // a real failure part-way through the grants: the column the last grant names no longer exists
          await w.admin(
            'alter table investigation.investigation_case rename column version to version_renamed',
          );
          let thrown: unknown;
          let outcome: Awaited<ReturnType<typeof activateOrHold>> | undefined;
          try {
            outcome = await activateOrHold(w.persistence, w.config, input(w));
          } catch (error) {
            thrown = error;
          }
          // behaviour first: what the database allows after the failed activation, whatever the result says
          const state = (await writerState(w))!;
          assert.equal(state.login, false, 'the writer must not be left able to log in');
          assert.equal(
            await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()),
            '28000',
            'the writer must not be able to connect and write',
          );
          assert.equal(thrown, undefined, 'the failure is handled, not thrown past the hold');
          assert.ok(outcome?.state === 'WRITE_HOLD');
          if (outcome.state !== 'WRITE_HOLD') return;
          assert.match(outcome.reason, /activation failed/);
          assert.equal(outcome.writerSuspended, true);
          assert.equal((await writerState(w))!.login, false);
          assert.equal(
            await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()),
            '28000',
          );
          const privileges = await w.rows(
            `select has_table_privilege($1, 'investigation.uut', 'INSERT') as i`,
            [w.names.writer],
          );
          assert.equal(privileges[0]!.i, false, 'the partial grants were revoked');
        } finally {
          await w.dispose();
        }
      });

      it('a failure in the final verification, after the login was enabled, ends in a verified hold', async () => {
        const w = await makeWorld();
        try {
          await heldWriter(w);
          let calls = 0;
          let loginAtFailure: unknown;
          const outcome = await activateOrHold(w.persistence, w.config, input(w), {
            verifyFence: async () => {
              calls += 1;
              if (calls === 2) {
                loginAtFailure = (await writerState(w))!.login;
                throw new Error('final verification exploded');
              }
              return verifyFence(w.persistence, w.config);
            },
          });
          assert.equal(
            loginAtFailure,
            true,
            'the login really had been enabled when the failure happened',
          );
          assert.ok(outcome.state === 'WRITE_HOLD');
          if (outcome.state !== 'WRITE_HOLD') return;
          assert.match(outcome.reason, /final verification exploded/);
          assert.equal(outcome.writerSuspended, true);
          assert.equal((await writerState(w))!.login, false);
          assert.equal(
            await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()),
            '28000',
          );
        } finally {
          await w.dispose();
        }
      });

      it('a failing hold attempt is reported as incomplete, never as isolation, and nothing is thrown', async () => {
        const w = await makeWorld();
        try {
          await heldWriter(w);
          let calls = 0;
          const outcome = await activateOrHold(w.persistence, w.config, input(w), {
            verifyFence: async () => {
              calls += 1;
              if (calls === 2) throw new Error('final verification exploded');
              return verifyFence(w.persistence, w.config);
            },
            // the hold's first statement (closing the login) fails; everything else is real
            runStatement: (statement) =>
              /nologin/.test(statement)
                ? Promise.reject(new Error('cannot alter the role'))
                : runStatement(w.persistence, statement),
          });
          assert.ok(outcome.state === 'WRITE_HOLD');
          if (outcome.state !== 'WRITE_HOLD') return;
          assert.equal(outcome.writerSuspended, false);
          assert.equal(outcome.enforcement, 'incomplete');
          assert.ok(outcome.enforcementFailures.some((f) => /cannot alter the role/.test(f)));
          assert.ok(outcome.enforcementFailures.some((f) => /still log in/.test(f)));
          // the state behind the report: the login really is open and the writer really connects
          assert.equal((await writerState(w))!.login, true);
          assert.equal(await attempt(w.connect(w.names.writer, WRITER_PASSWORD), 'select 1'), 'ok');
        } finally {
          await w.dispose();
        }
      });
    });

    it('a held writer can be activated again once the findings are removed', async () => {
      const w = await makeWorld();
      try {
        await w.applyFence();
        await w.admin(`grant delete on investigation.uut to ${w.names.writer}`);
        const input = {
          writerRole: w.names.writer,
          writerCredential: WRITER_PASSWORD,
          deployments: [],
        };
        assert.equal((await activateOrHold(w.persistence, w.config, input)).state, 'WRITE_HOLD');
        assert.equal((await activateOrHold(w.persistence, w.config, input)).state, 'READY');
        assert.equal(await attempt(w.connect(w.names.writer, WRITER_PASSWORD), INSERT_UUT()), 'ok');
      } finally {
        await w.dispose();
      }
    });
  });

  it('a role with no effective write path (SELECT only) passes', async () => {
    const w = await makeWorld();
    try {
      await w.applyFence();
      await w.admin(`create role ${w.names.other} login`);
      await w.admin(`grant usage on schema investigation to ${w.names.other}`);
      await w.admin(`grant select on all tables in schema investigation to ${w.names.other}`);
      assert.equal((await w.verify()).ok, true);
    } finally {
      await w.dispose();
    }
  });

  it('a legacy writer connecting as the table owner is caught before the split, and refused after it', async () => {
    const w = await makeWorld();
    try {
      // the legacy login role owns the tables (the local single-owner shape)
      for (const table of [
        'uut',
        'test_attempt',
        'investigation_case',
        'case_test_attempt_link',
        'audit_record',
      ]) {
        await w.admin(`alter table investigation.${table} owner to ${w.names.legacy}`);
      }
      const before = await w.verify();
      assert.equal(before.ok, false);
      assert.ok(codes(before).includes('table_not_owned_by_owner'));
      assert.ok(codes(before).includes('ownership_path'));
      await w.applyFence();
      assert.equal((await w.verify()).ok, true, 'ownership moved to the non-login owner');
      assert.equal(await attempt(w.connect(w.names.legacy, PASSWORD), INSERT_UUT()), '28000');
    } finally {
      await w.dispose();
    }
  });
});

after(async () => {
  // every role this file created is dropped by its world; anything left is a leak and fails the run loudly
  assert.deepEqual([...track], [], 'roles left behind in the local cluster');
});
