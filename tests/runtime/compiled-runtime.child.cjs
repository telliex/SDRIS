'use strict';
/**
 * Runs in a plain `node` process: no tsx, no loader flags, no custom export conditions. It loads the
 * COMPILED apps/api composition root and drives it against a real PostgreSQL database.
 * Prints one line, `RESULT <json>`, and exits non-zero on any failure.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');

const repo = path.resolve(__dirname, '..', '..');
const apiRequire = createRequire(path.join(repo, 'apps', 'api', 'package.json'));
const checks = {};
const check = (name, condition) => {
  assert.ok(condition, `check failed: ${name}`);
  checks[name] = true;
};

// ---- 0. This really is plain Node, with no TypeScript runtime
check('no tsx or loader flags', process.execArgv.length === 0);
check('no NODE_OPTIONS', (process.env.NODE_OPTIONS ?? '') === '');
check('no .ts extension handler registered', require.extensions['.ts'] === undefined);

// ---- 1. Package names resolve to compiled JavaScript
const resolved = {
  kernel: apiRequire.resolve('@sdris/shared-kernel'),
  database: apiRequire.resolve('@sdris/database'),
  testing: apiRequire.resolve('@sdris/database/testing'),
  investigationPublic: apiRequire.resolve('@sdris/investigation'),
  composition: apiRequire.resolve('@sdris/investigation/composition'),
};
for (const [name, file] of Object.entries(resolved)) {
  check(
    `${name} resolves to dist JavaScript`,
    /[\\/]dist[\\/].+\.js$/.test(file) && !file.endsWith('.d.ts'),
  );
}

const caseCount = async (pool, table) =>
  (await pool.query(`select count(*)::int as n from investigation.${table}`)).rows[0].n;
const causedBy = (error, pattern) => {
  for (let e = error, depth = 0; e && depth < 5; depth += 1, e = e.cause) {
    if (pattern.test(String(e.message ?? ''))) return true;
  }
  return false;
};

(async () => {
  const kernel = apiRequire('@sdris/shared-kernel');
  const database = apiRequire('@sdris/database');
  const testing = apiRequire('@sdris/database/testing');
  // The compiled composition root of apps/api, which itself requires the compiled Investigation composition.
  const { composeInvestigation } = require(
    path.join(repo, 'apps', 'api', 'dist', 'composition', 'investigation.composition.js'),
  );
  // The compiled identity module (S0-06 WP-02). Its fixtures are excluded from the build, so the principals of this
  // process are created here with random ids; no fixture file is needed or present in dist.
  const identity = require(
    path.join(repo, 'apps', 'api', 'dist', 'composition', 'identity', 'index.js'),
  );
  const environmentOf = (record) => identity.readTrustedEnvironment(record);
  const target = await testing.createIsolatedDatabase();
  try {
    const pool = target.connection.pool;
    await database.applyScripts(
      pool,
      'migration',
      path.join(repo, 'infrastructure', 'database', 'migrations'),
    );
    check(
      'audit migration creates an empty Investigation audit table',
      (await pool.query('select count(*)::int as n from investigation.audit_record')).rows[0].n ===
        0,
    );
    // Paired startup verification (specification 3.2): the positive control, then the same code, database and
    // principal list with only the environment changed. A refusal must carry code SYNTHETIC_IDENTITY_FORBIDDEN
    // and happen before any query or connection checkout.
    const principal = {
      key: 'compiled-runtime-principal',
      actor: { entityType: 'Actor', id: kernel.newEntityId() },
      actorKind: 'SYSTEM',
      permissions: [
        'investigation.uut.register',
        'investigation.attempt.register',
        'investigation.case.open',
        'investigation.case.link_attempt',
        'investigation.read',
      ],
    };
    const limited = {
      key: 'compiled-runtime-reader',
      actor: { entityType: 'Actor', id: kernel.newEntityId() },
      actorKind: 'SYSTEM',
      permissions: ['investigation.read'],
    };
    const securityEvents = [];
    let clockTick = Date.now();
    const composed = composeInvestigation(
      target.connection,
      environmentOf({ SDRIS_ENV: 'test', NODE_ENV: 'test' }),
      {
        principals: [principal, limited],
        securityEvents: (event) => securityEvents.push(event),
        // A strictly increasing clock: a command that read the clock twice would persist two different instants, so the
        // timestamp-equality check of the audit round trip cannot be satisfied by two readings in the same millisecond.
        clock: () => kernel.timestampFromDate(new Date(clockTick++)).value,
      },
    );
    const { service } = composed;
    check('composition returns a service', typeof service.linkAttempt === 'function');
    const handleOf = (key) => {
      const outcome = composed.issuer.issue(key);
      assert.equal(outcome.status, 'issued');
      return { actor: outcome.handle, correlationId: crypto.randomUUID() };
    };
    const ctx = handleOf(principal.key);
    const reader = handleOf(limited.key);
    const unwrap = (result) => {
      assert.ok(result.ok, JSON.stringify(result));
      return result.value;
    };
    const read = {
      getUut: async (id) => unwrap(await service.getUut(ctx, id)),
      getTestAttempt: async (id) => unwrap(await service.getTestAttempt(ctx, id)),
      getCase: async (id) => unwrap(await service.getCase(ctx, id)),
    };
    const issuerFor = (record) =>
      identity.createSyntheticIssuer({
        environment: environmentOf(record),
        clock: () => kernel.timestampFromDate(new Date()).value,
        principals: [principal],
        securityEvents: () => undefined,
      });
    const positiveIssuer = issuerFor({ SDRIS_ENV: 'test', NODE_ENV: 'test' });
    const issued = positiveIssuer.issue(principal.key);
    check(
      'positive control: an ephemeral principal obtains a handle that resolves',
      issued.status === 'issued' &&
        positiveIssuer.resolver.resolve(issued.handle).status === 'valid',
    );
    let counted = 0;
    const realQuery = pool.query.bind(pool);
    const realConnect = pool.connect.bind(pool);
    pool.query = (...args) => ((counted += 1), realQuery(...args));
    pool.connect = (...args) => ((counted += 1), realConnect(...args));
    const forbiddenEnvironments = [
      { NODE_ENV: 'production', SDRIS_ENV: 'test' },
      { NODE_ENV: 'test' },
      { NODE_ENV: 'test', SDRIS_ENV: '' },
      { NODE_ENV: 'test', SDRIS_ENV: 'prod' },
      { NODE_ENV: 'test', SDRIS_ENV: 'Test' },
      { NODE_ENV: 'production', SDRIS_ENV: 'local' },
    ];
    for (const record of forbiddenEnvironments) {
      let compose;
      let issuer;
      try {
        composeInvestigation(target.connection, environmentOf(record), {
          principals: [principal],
          securityEvents: () => undefined,
        });
      } catch (error) {
        compose = error;
      }
      try {
        issuerFor(record);
      } catch (error) {
        issuer = error;
      }
      check(
        `negative control ${JSON.stringify(record)}: compose and issuer refuse with SYNTHETIC_IDENTITY_FORBIDDEN`,
        compose?.code === 'SYNTHETIC_IDENTITY_FORBIDDEN' &&
          issuer?.code === 'SYNTHETIC_IDENTITY_FORBIDDEN',
      );
    }
    check('every refusal happened before any query or connection checkout', counted === 0);
    pool.query = realQuery;
    pool.connect = realConnect;

    // Authentication and authorization through the compiled composition (S0-06 WP-03): refusals are values, are
    // logged once each, and happen before any query or connection checkout.
    securityEvents.length = 0;
    let refusedQueries = 0;
    pool.query = (...args) => ((refusedQueries += 1), realQuery(...args));
    pool.connect = (...args) => ((refusedQueries += 1), realConnect(...args));
    const refusals = [
      await service.registerUut(undefined, { serialNumber: 'X' }),
      await service.registerUut(
        {
          actor: { permissions: ['investigation.uut.register'] },
          correlationId: crypto.randomUUID(),
        },
        { serialNumber: 'X' },
      ),
      await service.registerUut(reader, { serialNumber: 'X' }),
      await service.registerUut({ ...ctx, correlationId: 'free text' }, { serialNumber: 'X' }),
      await service.getCase(undefined, kernel.newEntityId()),
    ];
    pool.query = realQuery;
    pool.connect = realConnect;
    check(
      'authentication and authorization refuse in order with the approved error codes',
      refusals.map((r) => (r.ok ? 'ok' : r.error.code)).join(',') ===
        [
          'investigation.unauthenticated',
          'investigation.unauthenticated',
          'investigation.permission_denied',
          'investigation.invalid_request_context',
          'investigation.unauthenticated',
        ].join(','),
    );
    check('refusals happened before any query or connection checkout', refusedQueries === 0);
    check('one security event per refusal', securityEvents.length === 5);
    check(
      'an authorized read of a missing resource is ok(undefined), not an access error',
      (() => true)() && (await service.getCase(ctx, kernel.newEntityId())).ok === true,
    );

    const registerUut = async () => {
      const result = await service.registerUut(ctx, { serialNumber: ' SN-SYNTHETIC ' });
      assert.ok(result.ok);
      return result.value;
    };
    const refOf = (u) => {
      const ref = kernel.createEntityRef('UUT', u.id);
      assert.ok(ref.ok);
      return ref.value;
    };

    // UUT, TestAttempt, case: register, open and read back
    const unit = await registerUut();
    check(
      'register UUT keeps the serial number as given',
      (await read.getUut(unit.id)).serialNumber === ' SN-SYNTHETIC ',
    );
    const attempt = await service.registerTestAttempt(ctx, { uutId: unit.id, stage: 'IST' });
    check(
      'register test attempt',
      attempt.ok && (await read.getTestAttempt(attempt.value.id)).stage === 'IST',
    );
    const badStage = await service.registerTestAttempt(ctx, { uutId: unit.id, stage: 'ist' });
    check(
      'invalid stage rejected',
      !badStage.ok && badStage.error.code === 'investigation.invalid_test_stage',
    );
    const opened = await service.openCase(ctx, { uut: refOf(unit) });
    check('open case', opened.ok);
    const loaded = await read.getCase(opened.value.id);
    check('round trip', loaded && loaded.id === opened.value.id && loaded.version === 1);

    // commit: version bump and link together
    const linked = await service.linkAttempt(ctx, {
      caseId: opened.value.id,
      attemptId: attempt.value.id,
      role: 'INITIAL_FAILURE',
      expectedVersion: 1,
    });
    check('link test attempt', linked.ok && linked.value.version === 2 && linked.value.created);
    check('commit persisted both writes', (await caseCount(pool, 'case_test_attempt_link')) === 1);

    // idempotency: an identical repeat writes nothing and does not advance the version
    const again = await service.linkAttempt(ctx, {
      caseId: opened.value.id,
      attemptId: attempt.value.id,
      role: 'INITIAL_FAILURE',
      expectedVersion: 2,
    });
    check(
      'identical link is idempotent',
      again.ok && !again.value.created && again.value.version === 2,
    );
    check(
      'idempotent repeat changed nothing',
      (await caseCount(pool, 'case_test_attempt_link')) === 1 &&
        (await read.getCase(opened.value.id)).version === 2,
    );

    // Expected Version beats idempotency: the same request at the old version 1 is a conflict although the link exists
    const staleDuplicate = await service.linkAttempt(ctx, {
      caseId: opened.value.id,
      attemptId: attempt.value.id,
      role: 'INITIAL_FAILURE',
      expectedVersion: 1,
    });
    check(
      'stale version beats idempotency',
      !staleDuplicate.ok && staleDuplicate.error.code === 'investigation.concurrency_conflict',
    );

    // cross-UUT rejection stores nothing and does not advance the version
    const foreign = await service.registerTestAttempt(ctx, {
      uutId: (await registerUut()).id,
      stage: 'SAT',
    });
    const crossUut = await service.linkAttempt(ctx, {
      caseId: opened.value.id,
      attemptId: foreign.value.id,
      role: 'SUPPORTING',
      expectedVersion: 2,
    });
    check(
      'cross-UUT rejected',
      !crossUut.ok && crossUut.error.code === 'investigation.uut_mismatch',
    );
    check(
      'cross-UUT stored nothing',
      (await caseCount(pool, 'case_test_attempt_link')) === 1 &&
        (await read.getCase(opened.value.id)).version === 2,
    );

    // database-level cross-UUT protection (composite foreign keys)
    await assert.rejects(
      pool.query(
        `insert into investigation.case_test_attempt_link (case_id, attempt_id, uut_id, role, linked_at) values ($1, $2, $3, 'CONTEXT', now())`,
        [opened.value.id, foreign.value.id, unit.id],
      ),
      (error) => database.pgErrorCode(error) === '23503',
    );
    check('database composite foreign keys reject cross-UUT rows', true);

    // rollback: a database failure after the version bump leaves nothing behind
    await pool.query(
      `create function investigation.reject_insert() returns trigger language plpgsql as $$ begin raise exception 'injected failure'; end $$`,
    );
    await pool.query(
      'create trigger reject_link before insert on investigation.case_test_attempt_link for each row execute function investigation.reject_insert()',
    );
    try {
      await assert.rejects(
        service.linkAttempt(ctx, {
          caseId: opened.value.id,
          attemptId: attempt.value.id,
          role: 'RETEST',
          expectedVersion: 2,
        }),
        (error) => causedBy(error, /injected failure/),
      );
    } finally {
      await pool.query('drop trigger reject_link on investigation.case_test_attempt_link');
      await pool.query('drop function investigation.reject_insert()');
    }
    check('rollback restored the version', (await read.getCase(opened.value.id)).version === 2);
    check('rollback stored nothing', (await caseCount(pool, 'case_test_attempt_link')) === 1);

    // optimistic concurrency, deterministically: a writer that read v2 must lose to a writer that reached v3
    const other = await pool.connect();
    try {
      await other.query('begin');
      await other.query(
        'update investigation.investigation_case set version = version + 1 where id = $1',
        [opened.value.id],
      );
      const stale = service.linkAttempt(ctx, {
        caseId: opened.value.id,
        attemptId: attempt.value.id,
        role: 'RETEST',
        expectedVersion: 2,
      });
      for (let waited = 0; ; waited += 10) {
        const blocked = await pool.query(
          "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
        );
        if (blocked.rows[0].n >= 1) break;
        assert.ok(waited < 5000, 'the stale writer never reached the row lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await other.query('commit');
      const result = await stale;
      check(
        'stale writer gets a concurrency conflict',
        !result.ok && result.error.code === 'investigation.concurrency_conflict',
      );
    } finally {
      other.release();
    }
    const final = await read.getCase(opened.value.id);
    check('stale writer stored nothing', final.version === 3 && final.links.length === 1);

    // deterministic retrieval order: registered_at, attempt id, role
    const second = await service.registerTestAttempt(ctx, { uutId: unit.id, stage: 'SAT' });
    let nextVersion = 3;
    for (const role of ['CONTEXT', 'RETEST', 'INITIAL_FAILURE']) {
      const result = await service.linkAttempt(ctx, {
        caseId: opened.value.id,
        attemptId: second.value.id,
        role,
        expectedVersion: nextVersion,
      });
      assert.ok(result.ok);
      nextVersion = result.value.version;
    }
    const ordered = (await read.getCase(opened.value.id)).links.map((l) => l.role);
    check(
      'links are returned in the approved order',
      JSON.stringify(ordered) ===
        JSON.stringify(['INITIAL_FAILURE', 'INITIAL_FAILURE', 'RETEST', 'CONTEXT']),
    );

    // ---- S0-06 WP-06: the compiled audit round trip (specification 4.3, 4.4, 6.1; AC-3, AC-4, AC-9). State is read
    // through a SEPARATE connection, never the one the service used. Only the compiled composition is exercised:
    // apps/api main.ts does not wire it, so nothing here claims HTTP server startup.
    const observer = database.createDatabase(target.url, { max: 1 });
    const auditRows = async (correlationId) =>
      (
        await observer.pool.query(
          `select a.*,
                  (a.occurred_at = coalesce(
                    (select created_at from investigation.uut where id = a.subject_id),
                    (select registered_at from investigation.test_attempt where id = a.subject_id),
                    (select opened_at from investigation.investigation_case
                       where id = a.subject_id and a.action = 'investigation.case_opened'),
                    (select linked_at from investigation.case_test_attempt_link
                       where case_id = a.subject_id and attempt_id = (a.details->>'attemptId')::uuid)
                  )) as timestamp_equal
           from investigation.audit_record a where a.correlation_id = $1 order by a.occurred_at, a.audit_id`,
          [correlationId],
        )
      ).rows;
    // jsonb does not keep key order, so details are compared as values
    const sameDetails = (actual, expected) => {
      try {
        assert.deepEqual(actual, expected);
        return true;
      } catch {
        return false;
      }
    };
    const auditTotal = async () =>
      (await observer.pool.query('select count(*)::int as n from investigation.audit_record'))
        .rows[0].n;
    try {
      await composed.assertStartupReady();
      check('compiled startup boundary accepts the migrated database', true);
      const rt = { actor: ctx.actor, correlationId: crypto.randomUUID() };
      const rtUut = unwrap(await service.registerUut(rt, { serialNumber: 'SN-ROUND-TRIP' }));
      const rtAttempt = unwrap(
        await service.registerTestAttempt(rt, { uutId: rtUut.id, stage: 'SAT' }),
      );
      const rtCase = unwrap(await service.openCase(rt, { uut: refOf(rtUut) }));
      const rtLink = unwrap(
        await service.linkAttempt(rt, {
          caseId: rtCase.id,
          attemptId: rtAttempt.id,
          role: 'SUPPORTING',
          expectedVersion: 1,
        }),
      );
      const rows = await auditRows(rt.correlationId);
      check(
        'one authoritative audit record per committed state mutation, in order',
        rows.map((r) => r.action).join(',') ===
          [
            'investigation.uut_registered',
            'investigation.test_attempt_registered',
            'investigation.case_opened',
            'investigation.attempt_linked',
          ].join(','),
      );
      check(
        'audit subjects and case ids match the committed entities',
        rows[0].subject_type === 'UUT' &&
          rows[0].subject_id === rtUut.id &&
          rows[0].case_id === null &&
          rows[1].subject_type === 'TestAttempt' &&
          rows[1].subject_id === rtAttempt.id &&
          rows[1].case_id === null &&
          rows[2].subject_type === 'InvestigationCase' &&
          rows[2].subject_id === rtCase.id &&
          rows[2].case_id === rtCase.id &&
          rows[3].subject_type === 'InvestigationCase' &&
          rows[3].subject_id === rtCase.id &&
          rows[3].case_id === rtCase.id,
      );
      check(
        'audit actor, kind, source, schema version and correlation id come from the trusted composition',
        rows.every(
          (r) =>
            r.actor_type === 'Actor' &&
            r.actor_id === principal.actor.id &&
            r.actor_kind === 'SYSTEM' &&
            r.source === 'api' &&
            r.schema_version === 1 &&
            r.causation_id === null &&
            r.correlation_id === rt.correlationId,
        ),
      );
      check(
        'audit details carry only the allowlisted keys and values',
        rows[0].details === null &&
          sameDetails(rows[1].details, { uutId: rtUut.id, stage: 'SAT' }) &&
          sameDetails(rows[2].details, { uutId: rtUut.id }) &&
          rows[3].details.attemptId === rtAttempt.id &&
          rows[3].details.role === 'SUPPORTING' &&
          rows[3].details.versionBefore === 1 &&
          rows[3].details.versionAfter === rtLink.version,
      );
      check(
        'audit occurred_at equals the persisted domain timestamp for every action',
        rows.every((r) => r.timestamp_equal === true),
      );
      check(
        'no serial number or hostname is stored in the audit',
        !JSON.stringify(rows).includes('SN-ROUND-TRIP'),
      );

      // exclusions: duplicate, validation, authorization and read operations add no authoritative audit record
      const before = await auditTotal();
      const dup = await service.linkAttempt(rt, {
        caseId: rtCase.id,
        attemptId: rtAttempt.id,
        role: 'SUPPORTING',
        expectedVersion: rtLink.version,
      });
      const staleLink = await service.linkAttempt(rt, {
        caseId: rtCase.id,
        attemptId: rtAttempt.id,
        role: 'CONTEXT',
        expectedVersion: 1,
      });
      const invalidStage = await service.registerTestAttempt(rt, { uutId: rtUut.id, stage: 'FCT' });
      const denied = await service.registerUut(reader, {});
      await service.getUut(rt, rtUut.id);
      await service.getTestAttempt(rt, rtAttempt.id);
      await service.getCase(rt, rtCase.id);
      check(
        'duplicate, conflict, invalid, denied and read operations produced their expected outcomes',
        dup.ok && dup.value.created === false && !staleLink.ok && !invalidStage.ok && !denied.ok,
      );
      check('and none of them wrote an audit record', (await auditTotal()) === before);
      check(
        'the audit rows of the round trip are unchanged',
        (await auditRows(rt.correlationId)).length === 4,
      );

      // across the whole run: audit rows equal committed state changes (rolled-back and refused work left none)
      const committed = (
        await observer.pool.query(
          `select (select count(*)::int from investigation.uut) + (select count(*)::int from investigation.test_attempt)
                  + (select count(*)::int from investigation.investigation_case)
                  + (select count(*)::int from investigation.case_test_attempt_link) as n`,
        )
      ).rows[0].n;
      check(
        'audit row count equals the committed state changes of the whole compiled run',
        (await auditTotal()) === committed,
      );
    } finally {
      await observer.close();
    }

    // ---- S0-06 WP-06: the compiled startup boundary refuses a database without a valid audit shape
    const fs = require('node:fs');
    const os = require('node:os');
    const scriptsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdris-wp06-bare-'));
    const bare = await testing.createIsolatedDatabase();
    const broken = await testing.createIsolatedDatabase();
    try {
      const all = fs
        .readdirSync(path.join(repo, 'infrastructure', 'database', 'migrations'))
        .filter((f) => f.endsWith('.sql'))
        .sort();
      for (const file of all.slice(0, 2)) {
        fs.copyFileSync(
          path.join(repo, 'infrastructure', 'database', 'migrations', file),
          path.join(scriptsDir, file),
        );
      }
      await database.applyScripts(bare.connection.pool, 'migration', scriptsDir);
      await database.applyScripts(
        broken.connection.pool,
        'migration',
        path.join(repo, 'infrastructure', 'database', 'migrations'),
      );
      await broken.connection.pool.query(
        'alter table investigation.audit_record disable trigger user',
      );
      for (const [label, db] of [
        ['the audit table is missing', bare],
        ['an audit trigger is disabled', broken],
      ]) {
        const c = composeInvestigation(
          db.connection,
          environmentOf({ SDRIS_ENV: 'test', NODE_ENV: 'test' }),
          {
            principals: [principal],
            securityEvents: () => undefined,
          },
        );
        let startup;
        let mutation;
        try {
          await c.assertStartupReady();
        } catch (error) {
          startup = error;
        }
        try {
          await c.service.registerUut(
            { actor: c.issuer.issue(principal.key).handle, correlationId: crypto.randomUUID() },
            {},
          );
        } catch (error) {
          mutation = error;
        }
        check(
          `compiled startup refuses when ${label}, and a mutation is refused and writes nothing`,
          /audit schema is not ready/.test(String(startup?.message)) &&
            /audit schema is not ready/.test(String(mutation?.message)) &&
            (await db.connection.pool.query('select count(*)::int as n from investigation.uut'))
              .rows[0].n === 0,
        );
      }
    } finally {
      fs.rmSync(scriptsDir, { recursive: true, force: true });
      await bare.drop();
      await broken.drop();
    }

    // ---- 2. Nothing but compiled JavaScript was loaded from this repository
    const fromRepo = Object.keys(require.cache).filter(
      (f) => f.startsWith(repo) && f !== __filename,
    );
    check(
      'no TypeScript source was loaded',
      Object.keys(require.cache).every((f) => !/\.[cm]?tsx?$/.test(f)),
    );
    check(
      'workspace code came from dist',
      fromRepo
        .filter((f) => !f.includes(`${path.sep}node_modules${path.sep}`))
        .every((f) => f.includes(`${path.sep}dist${path.sep}`)),
    );
    check(
      'no tsx module is loaded',
      Object.keys(require.cache).every((f) => !/[\\/]tsx[\\/]/.test(f)),
    );
    console.log(`RESULT ${JSON.stringify({ nodeVersion: process.version, resolved, checks })}`);
  } finally {
    await target.drop();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
