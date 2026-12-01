import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { applyScripts, createPersistenceHandle } from '@sdris/database';
import { createIsolatedDatabase, type IsolatedDatabase } from '@sdris/database/testing';
import type {
  CaseTestAttemptLinkDto,
  ErrorDetailsByCode,
  InvestigationCaseDto,
  InvestigationErrorCode,
  LinkResultDto,
  TestAttemptDto,
  UutDto,
  UutRefDto,
} from '@sdris/contracts';
import type { InvestigationService, RequestContext } from '@sdris/investigation';
import { createInvestigationModule } from '@sdris/investigation/composition';
import { newEntityId, type CorrelationId, type EntityId } from '@sdris/shared-kernel';
import { CATALOGUE, findForbiddenKeys } from './contract-drift.spec';
import { readTrustedEnvironment } from './identity';
import { syntheticPrincipalsFixture } from './identity/synthetic-principals.fixtures';
import { composeInvestigation, type ComposedInvestigation } from './investigation.composition';

/**
 * Sample conformance (S0-07 specification 8, item 4) through the real composition on real PostgreSQL: real results of
 * every operation, including every one of the 15 error codes, are carried through a JSON round trip and compared with the
 * exchange contract by TEST-LOCAL code.
 *
 * Scope and limits, stated plainly: the round trip and the `undefined` to `null` step below exist only in this test.
 * They are not a serializer or a mapper of the product (none exists), and passing this test is evidence that today's
 * samples fit the contract types, NOT runtime validation of the contract and NOT wire conformance. The repository
 * variant of `concurrency_conflict` needs a race and is covered by the types only.
 */
const MIGRATIONS = path.resolve(__dirname, '../../../../infrastructure/database/migrations');
const MAX = 2147483647;

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type KeysOfUnion<T> = T extends unknown ? keyof T : never;

// The key tables below are tied to the contract types: a key added to or dropped from a DTO is a compile error here.
const UUT_KEYS = { required: ['id', 'createdAt'], optional: ['serialNumber', 'hostname'] } as const;
const ATTEMPT_KEYS = {
  required: ['id', 'uut', 'stage', 'registeredAt'],
  optional: ['externalExecutionReference'],
} as const;
const LINK_KEYS = {
  required: ['caseId', 'attemptId', 'uut', 'role', 'linkedAt'],
  optional: [],
} as const;
const CASE_KEYS = {
  required: ['id', 'uut', 'openedAt', 'version', 'links'],
  optional: [],
} as const;
const LINK_RESULT_KEYS = { required: ['version', 'link', 'created'], optional: [] } as const;
type KeyTable = { readonly required: readonly string[]; readonly optional: readonly string[] };
type TableKeys<T extends KeyTable> = T['required'][number] | T['optional'][number];
export type UutKeysMatch = Expect<Equal<TableKeys<typeof UUT_KEYS>, keyof UutDto>>;
export type AttemptKeysMatch = Expect<Equal<TableKeys<typeof ATTEMPT_KEYS>, keyof TestAttemptDto>>;
export type LinkKeysMatch = Expect<
  Equal<TableKeys<typeof LINK_KEYS>, keyof CaseTestAttemptLinkDto>
>;
export type CaseKeysMatch = Expect<Equal<TableKeys<typeof CASE_KEYS>, keyof InvestigationCaseDto>>;
export type LinkResultKeysMatch = Expect<
  Equal<TableKeys<typeof LINK_RESULT_KEYS>, keyof LinkResultDto>
>;

/**
 * The approved allowlist as data (specification 6.2): per code, each key with its value check and whether it is
 * optional. The key NAMES are tied to the contract's details type (a key added or dropped is a compile error); value
 * types and optionality are the approved ones and are checked on real samples, while the type-level exactness of the
 * contract itself is `contract-drift.spec.ts`. Samples can only show what a given run produced, so they are an addition
 * to, not a replacement for, those type assertions.
 */
interface Field {
  readonly check: (value: unknown) => boolean;
  readonly optional?: true;
}
const text = (value: unknown) => typeof value === 'string';
const integer = (value: unknown) => Number.isInteger(value);
const oneOf =
  (...allowed: readonly unknown[]) =>
  (value: unknown) =>
    allowed.includes(value);
const string: Field = { check: text };
const DETAIL_SPEC = {
  'investigation.unauthenticated': {},
  'investigation.invalid_request_context': { field: { check: oneOf('context', 'correlationId') } },
  'investigation.permission_denied': { requiredPermission: string },
  'investigation.invalid_link_role': { actual: string },
  'investigation.invalid_test_stage': { actual: { check: text, optional: true } },
  'investigation.invalid_expected_version': {
    reason: { check: oneOf('not_a_number', 'not_a_safe_integer', 'out_of_range') },
    minimum: { check: oneOf(1) },
    maximum: { check: oneOf(MAX) },
    actualType: {
      check: oneOf(
        'number',
        'string',
        'bigint',
        'boolean',
        'object',
        'undefined',
        'symbol',
        'function',
        'null',
      ),
    },
  },
  'investigation.uut_mismatch': { expected: string, actual: string },
  'investigation.case_not_found': { actual: string },
  'investigation.uut_not_found': { actual: string },
  'investigation.attempt_not_found': { actual: string },
  'investigation.case_already_exists': {},
  'investigation.uut_already_exists': {},
  'investigation.attempt_already_exists': {},
  'investigation.concurrency_conflict': {
    expectedVersion: { check: integer },
    actualVersion: { check: integer, optional: true },
  },
  'investigation.version_exhausted': {
    actualVersion: { check: oneOf(MAX) },
    maximumVersion: { check: oneOf(MAX) },
  },
} as const satisfies {
  [C in InvestigationErrorCode]: {
    readonly [K in KeysOfUnion<NonNullable<ErrorDetailsByCode[C]>>]: Field;
  };
};

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const asRecord = (value: unknown, what: string): Record<string, unknown> => {
  assert.ok(
    typeof value === 'object' && value !== null && !Array.isArray(value),
    `${what} is an object`,
  );
  return value as Record<string, unknown>;
};
const checkKeys = (value: unknown, table: KeyTable, what: string): Record<string, unknown> => {
  const record = asRecord(value, what);
  for (const key of table.required) assert.ok(key in record, `${what}.${key} is present`);
  for (const key of Object.keys(record)) {
    assert.ok(
      [...table.required, ...table.optional].includes(key),
      `${what}.${key} is not in the contract`,
    );
    assert.notEqual(
      record[key],
      null,
      `${what}.${key}: an absent optional property is omitted, never null`,
    );
    assert.notEqual(record[key], undefined, `${what}.${key} is defined`);
  }
  return record;
};
const isId = (v: unknown) => typeof v === 'string' && UUID_V7.test(v);
const isTimestamp = (v: unknown) => typeof v === 'string' && ISO_UTC.test(v);
const checkRef = (v: unknown, what: string) => {
  const r = checkKeys(v, { required: ['entityType', 'id'], optional: [] }, what);
  assert.equal(r.entityType, 'UUT');
  assert.ok(isId(r.id), `${what}.id`);
};
const checkUut = (v: unknown) => {
  const r = checkKeys(v, UUT_KEYS, 'uut');
  assert.ok(isId(r.id) && isTimestamp(r.createdAt));
};
const checkAttempt = (v: unknown) => {
  const r = checkKeys(v, ATTEMPT_KEYS, 'attempt');
  assert.ok(isId(r.id) && isTimestamp(r.registeredAt));
  assert.ok(['IST', 'SAT'].includes(r.stage as string));
  checkRef(r.uut, 'attempt.uut');
};
const checkLink = (v: unknown) => {
  const r = checkKeys(v, LINK_KEYS, 'link');
  assert.ok(isId(r.caseId) && isId(r.attemptId) && isTimestamp(r.linkedAt));
  assert.ok(['INITIAL_FAILURE', 'RETEST', 'SUPPORTING', 'CONTEXT'].includes(r.role as string));
  checkRef(r.uut, 'link.uut');
};
const checkVersion = (v: unknown) =>
  assert.ok(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX);
const checkCase = (v: unknown) => {
  const r = checkKeys(v, CASE_KEYS, 'case');
  assert.ok(isId(r.id) && isTimestamp(r.openedAt));
  checkVersion(r.version);
  checkRef(r.uut, 'case.uut');
  assert.ok(Array.isArray(r.links));
  (r.links as unknown[]).forEach(checkLink);
};
const checkLinkResult = (v: unknown) => {
  const r = checkKeys(v, LINK_RESULT_KEYS, 'linkResult');
  checkVersion(r.version);
  assert.equal(typeof r.created, 'boolean');
  checkLink(r.link);
};

/** Test-local stand-in for a future mapper: a JSON round trip, with an absent read value becoming `null`. */
const throughTheWire = (result: unknown, absentIsNull: boolean): Record<string, unknown> => {
  const wire = JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
  if (wire.ok === true && !('value' in wire) && absentIsNull) wire.value = null;
  return wire;
};

describe('contract conformance of real results (real PostgreSQL, test-local checks only)', () => {
  let target: IsolatedDatabase;
  let composed: ComposedInvestigation;
  let service: InvestigationService;
  let ctx: RequestContext;
  const seenCodes = new Set<string>();
  const ctxFor = (key: string): RequestContext => {
    const issued = composed.issuer.issue(key);
    assert.equal(issued.status, 'issued');
    return {
      actor: (issued as { handle: RequestContext['actor'] }).handle,
      correlationId: randomUUID() as CorrelationId,
    };
  };
  /** Checks one failure against the catalogue and the allowlist, and counts the code as observed. */
  const checkFailure = (result: unknown, expected: InvestigationErrorCode) => {
    const wire = throughTheWire(result, false);
    assert.equal(wire.ok, false);
    const error = asRecord(wire.error, 'error');
    assert.equal(error.code, expected);
    assert.ok(expected in CATALOGUE, 'the code is in the catalogue');
    assert.ok(typeof error.message === 'string' && error.message.length > 0);
    for (const key of Object.keys(error)) {
      assert.ok(['code', 'message', 'details', 'correlationId'].includes(key), `error.${key}`);
    }
    const spec: Readonly<Record<string, Field>> = DETAIL_SPEC[expected];
    const allowed = Object.keys(spec);
    const details = error.details === undefined ? {} : asRecord(error.details, 'details');
    for (const key of Object.keys(details)) {
      assert.ok(allowed.includes(key), `${expected}: details.${key} is outside the allowlist`);
    }
    for (const [key, field] of Object.entries(spec)) {
      if (key in details) {
        assert.ok(
          field.check(details[key]),
          `${expected}: details.${key} has the wrong value or type`,
        );
      } else {
        assert.ok(field.optional === true, `${expected}: required details.${key} is missing`);
      }
    }
    if (allowed.length === 0)
      assert.equal(error.details, undefined, `${expected} carries no details`);
    assert.deepEqual(findForbiddenKeys(wire), []);
    seenCodes.add(expected);
    return error;
  };
  const checkSuccess = (result: unknown, check: (value: unknown) => void, absentIsNull = false) => {
    const wire = throughTheWire(result, absentIsNull);
    assert.equal(wire.ok, true);
    assert.deepEqual(Object.keys(wire).sort(), ['ok', 'value']);
    check(wire.value);
    assert.deepEqual(findForbiddenKeys(wire), []);
    return wire.value;
  };

  before(async () => {
    target = await createIsolatedDatabase();
    await applyScripts(target.connection.pool, 'migration', MIGRATIONS);
    composed = composeInvestigation(
      target.connection,
      readTrustedEnvironment({ SDRIS_ENV: 'test', NODE_ENV: 'test' }),
      { principals: syntheticPrincipalsFixture, securityEvents: () => undefined },
    );
    service = composed.service;
    ctx = ctxFor('fixture-engineer');
  });
  after(async () => {
    await target.drop();
  });

  it('every successful operation fits the contract, and absence is ok(null) on the wire', async () => {
    const uut = checkSuccess(
      await service.registerUut(ctx, { serialNumber: 'SN-1' }),
      checkUut,
    ) as UutDto;
    checkSuccess(await service.registerUut(ctx, {}), checkUut);
    const ref: UutRefDto = { entityType: 'UUT', id: uut.id };
    const attempt = checkSuccess(
      await service.registerTestAttempt(ctx, {
        uutId: uut.id as never,
        stage: 'SAT',
        externalExecutionReference: 'run-1',
      }),
      checkAttempt,
    ) as TestAttemptDto;
    checkSuccess(
      await service.registerTestAttempt(ctx, { uutId: uut.id as never, stage: 'IST' }),
      checkAttempt,
    );
    const opened = checkSuccess(
      await service.openCase(ctx, { uut: ref as never }),
      checkCase,
    ) as InvestigationCaseDto;
    checkSuccess(
      await service.linkAttempt(ctx, {
        caseId: opened.id as never,
        attemptId: attempt.id as never,
        role: 'RETEST',
        expectedVersion: 1,
      }),
      checkLinkResult,
    );
    checkSuccess(
      await service.linkAttempt(ctx, {
        caseId: opened.id as never,
        attemptId: attempt.id as never,
        role: 'RETEST',
        expectedVersion: 2,
      }),
      checkLinkResult,
    );
    checkSuccess(await service.getUut(ctx, uut.id as never), checkUut, true);
    checkSuccess(await service.getTestAttempt(ctx, attempt.id as never), checkAttempt, true);
    const loaded = checkSuccess(
      await service.getCase(ctx, opened.id as never),
      checkCase,
      true,
    ) as InvestigationCaseDto;
    assert.equal(loaded.links.length, 1);
    for (const read of [
      service.getUut(ctx, newEntityId<'UUT'>()),
      service.getTestAttempt(ctx, newEntityId<'TestAttempt'>()),
      service.getCase(ctx, newEntityId<'InvestigationCase'>()),
    ]) {
      const wire = throughTheWire(await read, true);
      assert.deepEqual(wire, { ok: true, value: null });
    }
  });

  it('absent optional properties are omitted on the wire, never null', async () => {
    const result = await service.registerUut(ctx, {});
    const wire = throughTheWire(result, false);
    assert.deepEqual(Object.keys(asRecord(wire.value, 'uut')).sort(), ['createdAt', 'id']);
  });

  it('every one of the 15 error codes comes out of the real service in the shape the allowlist names', async () => {
    const reader = ctxFor('fixture-reader');
    const uut = (await service.registerUut(ctx, {})) as {
      ok: true;
      value: { id: EntityId<'UUT'> };
    };
    const other = (await service.registerUut(ctx, {})) as {
      ok: true;
      value: { id: EntityId<'UUT'> };
    };
    const ref = { entityType: 'UUT' as const, id: uut.value.id };
    const attempt = (await service.registerTestAttempt(ctx, {
      uutId: uut.value.id,
      stage: 'IST',
    })) as { ok: true; value: { id: EntityId<'TestAttempt'> } };
    const foreign = (await service.registerTestAttempt(ctx, {
      uutId: other.value.id,
      stage: 'IST',
    })) as { ok: true; value: { id: EntityId<'TestAttempt'> } };
    const opened = (await service.openCase(ctx, { uut: ref })) as {
      ok: true;
      value: { id: EntityId<'InvestigationCase'> };
    };
    const link = (expectedVersion: unknown, role = 'RETEST', attemptId = attempt.value.id) =>
      service.linkAttempt(ctx, {
        caseId: opened.value.id,
        attemptId,
        role,
        expectedVersion: expectedVersion as number,
      });

    checkFailure(
      await service.registerUut(undefined as never, {}),
      'investigation.unauthenticated',
    );
    checkFailure(
      await service.registerUut({ ...ctx, correlationId: 'free text' as CorrelationId }, {}),
      'investigation.invalid_request_context',
    );
    const denied = checkFailure(
      await service.registerUut(reader, {}),
      'investigation.permission_denied',
    );
    assert.deepEqual(denied.details, { requiredPermission: 'investigation.uut.register' });
    checkFailure(await link(1, 'ROOT_CAUSE'), 'investigation.invalid_link_role');
    checkFailure(
      await service.registerTestAttempt(ctx, { uutId: uut.value.id, stage: 'FCT' }),
      'investigation.invalid_test_stage',
    );
    const invalidVersion = checkFailure(await link('1'), 'investigation.invalid_expected_version');
    assert.deepEqual(invalidVersion.details, {
      reason: 'not_a_number',
      minimum: 1,
      maximum: MAX,
      actualType: 'string',
    });
    checkFailure(await link(1, 'RETEST', foreign.value.id), 'investigation.uut_mismatch');
    checkFailure(
      await service.linkAttempt(ctx, {
        caseId: newEntityId<'InvestigationCase'>(),
        attemptId: attempt.value.id,
        role: 'RETEST',
        expectedVersion: 1,
      }),
      'investigation.case_not_found',
    );
    checkFailure(
      await service.linkAttempt(ctx, {
        caseId: opened.value.id,
        attemptId: newEntityId<'TestAttempt'>(),
        role: 'RETEST',
        expectedVersion: 1,
      }),
      'investigation.attempt_not_found',
    );
    checkFailure(
      await service.registerTestAttempt(ctx, { uutId: newEntityId<'UUT'>(), stage: 'IST' }),
      'investigation.uut_not_found',
    );
    const conflict = checkFailure(await link(7), 'investigation.concurrency_conflict');
    assert.deepEqual(
      conflict.details,
      { expectedVersion: 7, actualVersion: 1 },
      'the service variant carries both versions',
    );
    await target.connection.pool.query(
      'update investigation.investigation_case set version = $1 where id = $2',
      [MAX, opened.value.id],
    );
    const exhausted = checkFailure(await link(MAX), 'investigation.version_exhausted');
    assert.deepEqual(exhausted.details, { actualVersion: MAX, maximumVersion: MAX });

    // duplicate identifiers: a module built with a fixed generator, as the existing integration tests do
    const fixedId = newEntityId<'UUT'>();
    const fixed = createInvestigationModule(createPersistenceHandle(target.connection), {
      actorResolver: composed.issuer.resolver,
      securityLog: { record: () => undefined },
      source: 'test',
      newId: <T extends string>() => fixedId as unknown as EntityId<T>,
    }).service;
    checkSuccess(await fixed.registerUut(ctx, {}), checkUut);
    checkFailure(await fixed.registerUut(ctx, {}), 'investigation.uut_already_exists');
  });

  it('the duplicate attempt and case codes also fit', async () => {
    const own = (await service.registerUut(ctx, {})) as {
      ok: true;
      value: { id: EntityId<'UUT'> };
    };
    const fixedId = newEntityId<'UUT'>();
    const fixed = createInvestigationModule(createPersistenceHandle(target.connection), {
      actorResolver: composed.issuer.resolver,
      securityLog: { record: () => undefined },
      source: 'test',
      newId: <T extends string>() => fixedId as unknown as EntityId<T>,
    }).service;
    checkSuccess(
      await fixed.registerTestAttempt(ctx, { uutId: own.value.id, stage: 'IST' }),
      checkAttempt,
    );
    checkFailure(
      await fixed.registerTestAttempt(ctx, { uutId: own.value.id, stage: 'IST' }),
      'investigation.attempt_already_exists',
    );
    const caseId = newEntityId<'InvestigationCase'>();
    const fixedCase = createInvestigationModule(createPersistenceHandle(target.connection), {
      actorResolver: composed.issuer.resolver,
      securityLog: { record: () => undefined },
      source: 'test',
      newId: <T extends string>() => caseId as unknown as EntityId<T>,
    }).service;
    checkSuccess(
      await fixedCase.openCase(ctx, { uut: { entityType: 'UUT', id: own.value.id } }),
      checkCase,
    );
    checkFailure(
      await fixedCase.openCase(ctx, { uut: { entityType: 'UUT', id: own.value.id } }),
      'investigation.case_already_exists',
    );
  });

  it('all 15 codes were observed in this run (the repository conflict variant is covered by types only)', () => {
    assert.deepEqual([...seenCodes].sort(), Object.keys(CATALOGUE).sort());
  });
});
