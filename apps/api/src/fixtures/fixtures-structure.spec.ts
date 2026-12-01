import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { isEntityId } from '@sdris/shared-kernel';
import {
  ENTITY_IDS,
  ENTITY_REFS,
  MISSING_ENTITY_REFS,
  buildEntityFixtures,
  buildScenarios,
  createSequentialIdSource,
  createSyntheticClock,
  entityId,
  isEntityRef,
  isFixtureEntityRef,
  syntheticId,
  syntheticTimestamp,
  type EntityFixtures,
  type Scenario,
} from '@sdris/testing';

/**
 * S0-08 determinism, structure and referential-integrity tests. They are test-local runtime checks over declared
 * data: they do not execute any scenario, are not golden tests, and do not claim runtime validation or wire
 * conformance of the S0-07 contracts (which are TypeScript types).
 */

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FIXTURE_NAMESPACE = '0190a5b1-0000-7000-8000-';
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SCENARIO_ID = /^[A-Z]{2}-\d{2}[a-z]?$/;

type Fixtures = EntityFixtures;
type Mutable = Record<string, unknown>;

const clone = <T>(value: T): T => structuredClone(value);
const group = (fx: Fixtures, prefix: string): Array<[string, Record<string, unknown>]> =>
  Object.entries(fx)
    .filter(([name]) => name.startsWith(prefix))
    .map(([name, value]) => [name, value as Record<string, unknown>]);

/** Every leaf path of a value; array indexes are normalised to `[*]`, optional/absent fields are not leaves. */
function leaves(value: unknown, prefix = ''): Array<[string, unknown]> {
  if (Array.isArray(value)) return value.flatMap((item) => leaves(item, `${prefix}[*]`));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) =>
      leaves(item, prefix === '' ? key : `${prefix}.${key}`),
    );
  }
  return [[prefix, value]];
}

// ---- entity integrity ---------------------------------------------------------------------------------------

function checkEntityIntegrity(fx: Fixtures): string[] {
  const errors: string[] = [];
  const uutIds = new Set(group(fx, 'uut.').map(([, u]) => u['id'] as string));
  const attempts = new Map(group(fx, 'attempt.').map(([, a]) => [a['id'] as string, a]));
  const uutOf = (o: Mutable): string => (o['uut'] as { id: string }).id;
  const caseA = ENTITY_IDS['case.A'];

  // identifiers: valid UUIDv7, in the fixture namespace, unique per distinct entity
  const entityIds: string[] = [
    ...group(fx, 'uut.').map(([, u]) => u['id'] as string),
    ...group(fx, 'attempt.').map(([, a]) => a['id'] as string),
    caseA,
  ];
  for (const id of [...entityIds, ...MISSING_ENTITY_REFS.map((ref) => ENTITY_IDS[ref])]) {
    if (!UUIDV7.test(id) || !id.startsWith(FIXTURE_NAMESPACE)) errors.push(`invalid id ${id}`);
  }
  if (new Set(entityIds).size !== entityIds.length) errors.push('duplicate entity id');
  for (const ref of MISSING_ENTITY_REFS) {
    if (entityIds.includes(ENTITY_IDS[ref])) errors.push(`${ref} resolves to an existing entity`);
  }

  for (const [name, a] of group(fx, 'attempt.')) {
    if (!uutIds.has(uutOf(a))) errors.push(`${name}: dangling uut`);
  }
  const nested = group(fx, 'case.').flatMap(([name, c]) =>
    (c['links'] as Mutable[]).map((l) => ({ name, link: l, owner: c })),
  );
  for (const [name, c] of group(fx, 'case.')) {
    if (c['id'] !== caseA) errors.push(`${name}: not the id of case.A`);
    if (!uutIds.has(uutOf(c))) errors.push(`${name}: dangling uut`);
  }
  for (const { name, link, owner } of nested) {
    const attempt = attempts.get(link['attemptId'] as string);
    if (link['caseId'] !== owner['id']) errors.push(`${name}: link caseId differs from its case`);
    if (!attempt) errors.push(`${name}: link attempt missing`);
    else if (uutOf(attempt) !== uutOf(owner) || uutOf(link) !== uutOf(owner))
      errors.push(`${name}: link crosses UUTs`);
  }
  // a standalone link must reference an existing case and attempt of one UUT and equal a nested link
  const nestedLinks = nested.map((n) => n.link);
  for (const [name, l] of group(fx, 'link.')) {
    const attempt = attempts.get(l['attemptId'] as string);
    if (l['caseId'] !== caseA) errors.push(`${name}: caseId references no case fixture`);
    if (!attempt) errors.push(`${name}: attemptId references no attempt fixture`);
    else if (JSON.stringify(attempt['uut']) !== JSON.stringify(l['uut']))
      errors.push(`${name}: uut differs from the referenced attempt uut`);
    if (!nestedLinks.some((n) => JSON.stringify(n) === JSON.stringify(l)))
      errors.push(`${name}: not equal to a nested link of a case fixture`);
  }

  // timestamps: ISO UTC and strictly increasing along the chain (uut < attempt < case < link)
  const times = (list: Array<[string, Mutable]>, key: string): string[] =>
    list.map(([, o]) => o[key] as string);
  const all = [
    ...times(group(fx, 'uut.'), 'createdAt'),
    ...times(group(fx, 'attempt.'), 'registeredAt'),
    ...times(group(fx, 'case.'), 'openedAt'),
    ...nestedLinks.map((l) => l['linkedAt'] as string),
    ...times(group(fx, 'link.'), 'linkedAt'),
  ];
  for (const t of all)
    if (!ISO_UTC.test(t) || !isEntityIdTime(t)) errors.push(`bad timestamp ${t}`);
  const strictlyIncreasing = (values: string[]): boolean =>
    values.every((v, i) => i === 0 || v > values[i - 1]!);
  if (!strictlyIncreasing(times(group(fx, 'uut.'), 'createdAt'))) errors.push('uut times');
  if (!strictlyIncreasing(times(group(fx, 'attempt.'), 'registeredAt')))
    errors.push('attempt times');
  if (!strictlyIncreasing(times(group(fx, 'link.'), 'linkedAt'))) errors.push('link times');
  const maxOf = (v: string[]): string => [...v].sort().at(-1)!;
  const minOf = (v: string[]): string => [...v].sort()[0]!;
  const uutMax = maxOf(times(group(fx, 'uut.'), 'createdAt'));
  const attemptMin = minOf(times(group(fx, 'attempt.'), 'registeredAt'));
  const attemptMax = maxOf(times(group(fx, 'attempt.'), 'registeredAt'));
  const caseMin = minOf(times(group(fx, 'case.'), 'openedAt'));
  const linkMin = minOf(
    [...nestedLinks, ...group(fx, 'link.').map(([, l]) => l)].map((l) => l['linkedAt'] as string),
  );
  if (!(uutMax < attemptMin && attemptMax < caseMin && caseMin < linkMin))
    errors.push('timestamps do not increase along the chain');
  return errors;
}

/** A timestamp that really is a valid calendar instant (the pattern alone would accept 2026-02-30). */
function isEntityIdTime(value: string): boolean {
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}

// ---- scenario structure ---------------------------------------------------------------------------------------

const ACCESS_CODES = new Set([
  'investigation.unauthenticated',
  'investigation.invalid_request_context',
  'investigation.permission_denied',
]);
const CLASS_CODES: Record<string, (code: string) => boolean> = {
  invalid_input: (c) =>
    ['invalid_test_stage', 'invalid_link_role', 'invalid_expected_version'].includes(
      c.replace('investigation.', ''),
    ),
  access: (c) => ACCESS_CODES.has(c),
  missing_entity: (c) =>
    ['uut_not_found', 'attempt_not_found', 'case_not_found'].includes(
      c.replace('investigation.', ''),
    ),
  duplicate: (c) =>
    ['uut_already_exists', 'attempt_already_exists', 'case_already_exists'].includes(
      c.replace('investigation.', ''),
    ),
  conflict: (c) => c === 'investigation.concurrency_conflict',
  cross_uut: (c) => c === 'investigation.uut_mismatch',
  exhaustion: (c) => c === 'investigation.version_exhausted',
};
const WRITE_AUDIT: Record<string, string> = {
  registerUut: 'uut_registered',
  registerTestAttempt: 'test_attempt_registered',
  openCase: 'case_opened',
  linkAttempt: 'attempt_linked',
};
const REF_BY_ID = new Map<string, string[]>();
for (const ref of ENTITY_REFS) {
  if (ref.startsWith('link.')) continue;
  const id = ENTITY_IDS[ref as keyof typeof ENTITY_IDS];
  REF_BY_ID.set(id, [...(REF_BY_ID.get(id) ?? []), ref]);
}

function refOf(id: unknown): string | undefined {
  return typeof id === 'string' ? REF_BY_ID.get(id)?.[0] : undefined;
}

function checkScenarios(scenarios: readonly Scenario[]): string[] {
  const errors: string[] = [];
  const ids = scenarios.map((s) => s.id);
  if (new Set(ids).size !== ids.length) errors.push('duplicate scenario id');
  for (const s of scenarios) {
    const fail = (message: string): void => void errors.push(`${s.id}: ${message}`);
    if (!SCENARIO_ID.test(s.id)) fail('bad scenario id');
    for (const g of s.givenEntities)
      if (!isEntityRef(g)) fail(`unknown givenEntities ref ${String(g)}`);

    const requests: Array<Record<string, unknown>> = (
      Array.isArray(s.request) ? s.request : [s.request]
    ) as Array<Record<string, unknown>>;
    // every referenced id resolves in the registry
    const referenced: Array<[string, unknown]> = requests.flatMap((r) =>
      ['id', 'uutId', 'caseId', 'attemptId'].flatMap((k) =>
        k in r ? [[k, r[k]] as [string, unknown]] : [],
      ),
    );
    for (const r of requests)
      if ('uut' in r) referenced.push(['uut.id', (r['uut'] as { id: unknown }).id]);
    for (const [key, id] of referenced)
      if (refOf(id) === undefined) fail(`${key} resolves to no registry entity`);

    // class and outcome agree
    if (s.class === 'valid' && s.outcome.kind !== 'success')
      fail('valid scenario with an error outcome');
    if (
      s.class === 'missing_entity' &&
      s.outcome.kind === 'error' &&
      !CLASS_CODES['missing_entity']!(s.outcome.code)
    )
      fail('missing_entity class with a foreign error code');
    if (s.class !== 'valid' && s.class !== 'missing_entity') {
      if (s.outcome.kind !== 'error' || !CLASS_CODES[s.class]!(s.outcome.code))
        fail(`class ${s.class} does not match its outcome`);
    }
    if (
      s.outcome.kind === 'error' &&
      s.outcome.code === 'investigation.uut_mismatch' &&
      s.class !== 'cross_uut'
    )
      fail('uut_mismatch must be classified cross_uut');

    // requires tags match the outcome that needs them (7.7)
    const code = s.outcome.kind === 'error' ? s.outcome.code : '';
    const needs = code.endsWith('_already_exists')
      ? 'id_collision'
      : code === 'investigation.version_exhausted'
        ? 'version_at_maximum'
        : s.operation === 'linkAttempt' && Array.isArray(s.request)
          ? 'concurrent_race'
          : undefined;
    if (s.requires !== needs)
      fail(`requires ${String(s.requires)} but the outcome needs ${String(needs)}`);
    if (Array.isArray(s.request) !== (s.requires === 'concurrent_race'))
      fail('only a concurrent_race scenario has an ordered pair of requests');

    // the invalid-by-type escape: only LA-07a and LA-07b, and both use it (F11)
    const isEscape = s.inputKind === 'invalid_by_type';
    if (isEscape !== (s.id === 'LA-07a' || s.id === 'LA-07b'))
      fail('invalid_by_type outside LA-07a/b');

    // audit categories
    const writes = WRITE_AUDIT[s.operation];
    if (writes === undefined && s.audit.length > 0) fail('a read has an audit category');
    if (s.audit.some((a) => a !== writes)) fail('audit category of another operation');
    const idempotentLink =
      s.operation === 'linkAttempt' && s.givenEntities.includes('case.A.linked');
    const expectedAudit =
      s.id === 'LA-12'
        ? 1
        : s.outcome.kind === 'success' && writes !== undefined && !idempotentLink
          ? 1
          : 0;
    if (s.audit.length !== expectedAudit) fail(`expected ${expectedAudit} audit categories`);

    // reachability closure of linkAttempt scenarios (7.4)
    if (s.operation === 'linkAttempt') {
      for (const r of requests) {
        const caseRef = refOf(r['caseId']);
        const attemptRef = refOf(r['attemptId']);
        const caseGiven = s.givenEntities.some((g) => g.startsWith('case.'));
        if (!caseGiven && code !== 'investigation.case_not_found') fail('the case is not given');
        if (
          attemptRef !== undefined &&
          !attemptRef.startsWith('missing.') &&
          !s.givenEntities.includes(attemptRef as never)
        )
          fail(`attempt ${attemptRef} is not given`);
        if (caseRef?.startsWith('missing.') && code !== 'investigation.case_not_found')
          fail('missing case');
        if (attemptRef?.startsWith('missing.') && code !== 'investigation.attempt_not_found')
          fail('missing attempt');
        if (attemptRef === 'attempt.B1' && code !== 'investigation.uut_mismatch')
          fail('cross-UUT attempt');
        if (code === 'investigation.uut_mismatch' && attemptRef !== 'attempt.B1')
          fail('uut_mismatch without a foreign attempt');
      }
    }
  }
  return errors;
}

// The expected symbolic references of every scenario, transcribed from section 5 of the specification.
const EXPECTED_REFS: Record<string, Record<string, string>> = {
  'GU-01': { id: 'uut.A' },
  'GU-02': { id: 'missing.uut' },
  'GU-03': { id: 'uut.A' },
  'GU-04': { id: 'uut.A' },
  'GA-01': { id: 'attempt.A1' },
  'GA-02': { id: 'missing.attempt' },
  'GC-01': { id: 'case.A' },
  'GC-02': { id: 'missing.case' },
  'GC-03': { id: 'case.A' },
  'RA-01': { uutId: 'uut.A' },
  'RA-02': { uutId: 'uut.A' },
  'RA-03': { uutId: 'uut.A' },
  'RA-04': { uutId: 'uut.A' },
  'RA-05': { uutId: 'uut.A' },
  'RA-06': { uutId: 'missing.uut' },
  'RA-07': { uutId: 'uut.A' },
  'RA-08': { uutId: 'uut.A' },
  'OC-01': { 'uut.id': 'uut.A' },
  'OC-02': { 'uut.id': 'missing.uut' },
  'OC-03': { 'uut.id': 'uut.A' },
  'OC-04': { 'uut.id': 'uut.A' },
  'LA-01': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-02': { caseId: 'case.A', attemptId: 'attempt.A2' },
  'LA-03': { caseId: 'case.A', attemptId: 'attempt.A2' },
  'LA-04': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-05': { caseId: 'case.A', attemptId: 'attempt.A2' },
  'LA-06': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-07a': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-07b': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-07c': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-07d': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-07e': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-08': { caseId: 'missing.case', attemptId: 'attempt.A1' },
  'LA-09': { caseId: 'case.A', attemptId: 'missing.attempt' },
  'LA-10': { caseId: 'case.A', attemptId: 'attempt.B1' },
  'LA-11': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-13': { caseId: 'case.A', attemptId: 'attempt.A1' },
  'LA-14': { caseId: 'case.A', attemptId: 'attempt.A1' },
};
const EXPECTED_PAIR = [
  { caseId: 'case.A', attemptId: 'attempt.A1' },
  { caseId: 'case.A', attemptId: 'attempt.A2' },
];

function checkIntendedReferences(scenarios: readonly Scenario[]): string[] {
  const errors: string[] = [];
  for (const s of scenarios) {
    if (s.id === 'RU-01' || s.operation === 'registerUut') continue;
    const requests = (Array.isArray(s.request) ? s.request : [s.request]) as Array<
      Record<string, unknown>
    >;
    const expected = Array.isArray(s.request) ? EXPECTED_PAIR : [EXPECTED_REFS[s.id]];
    requests.forEach((r, index) => {
      const want = expected[index];
      if (!want) return void errors.push(`${s.id}: no expected references`);
      for (const [key, ref] of Object.entries(want)) {
        const actual = key === 'uut.id' ? (r['uut'] as { id: unknown }).id : r[key];
        if (actual !== ENTITY_IDS[ref as keyof typeof ENTITY_IDS])
          errors.push(`${s.id}: ${key} does not name ${ref}`);
      }
    });
  }
  return errors;
}

// ---- tests ------------------------------------------------------------------------------------------------------

describe('S0-08 determinism', () => {
  it('building the entity fixtures and the scenarios twice gives deeply equal, unshared results', () => {
    const a = buildEntityFixtures();
    const b = buildEntityFixtures();
    assert.deepEqual(a, b);
    assert.notEqual(a, b);
    assert.notEqual(a['case.A.linked'].links, b['case.A.linked'].links);
    assert.deepEqual(buildScenarios(), buildScenarios());
    assert.notEqual(buildScenarios()[0], buildScenarios()[0]);
  });

  it('mutating one build does not change another (no shared mutable state)', () => {
    const a = buildScenarios();
    const first = a[0]!.request as Record<string, unknown>;
    first['serialNumber'] = 'CHANGED';
    assert.deepEqual(buildScenarios()[0]!.request, {
      serialNumber: 'SYNTH-SN-0001',
      hostname: 'synth-host-01',
    });
  });

  it('syntheticId and syntheticTimestamp are pure and use the specified formats', () => {
    assert.equal(syntheticId('UUT', 1), '0190a5b1-0000-7000-8000-100000000001');
    assert.equal(syntheticId('TestAttempt', 2), '0190a5b1-0000-7000-8000-200000000002');
    assert.equal(syntheticId('InvestigationCase', 0x900), '0190a5b1-0000-7000-8000-300000000900');
    assert.equal(syntheticId('UUT', 1), syntheticId('UUT', 1));
    assert.equal(syntheticTimestamp(0), '2026-01-01T00:00:00.000Z');
    assert.equal(syntheticTimestamp(61), '2026-01-01T00:01:01.000Z');
    assert.throws(() => syntheticId('UUT', -1), RangeError);
    assert.throws(() => syntheticId('UUT', 1.5), RangeError);
    assert.throws(() => syntheticTimestamp(-1), RangeError);
    assert.ok(isEntityId(syntheticId('UUT', 1)));
  });

  it('every id source is a new closure with its own counter (no global counter)', () => {
    const first = createSequentialIdSource();
    const second = createSequentialIdSource();
    assert.equal(first(), '0190a5b1-0000-7000-8000-f00000000001');
    assert.equal(first(), '0190a5b1-0000-7000-8000-f00000000002');
    assert.equal(second(), '0190a5b1-0000-7000-8000-f00000000001');
    assert.ok(isEntityId(createSequentialIdSource()()));
  });

  it('a scripted id source is positional, reuses ids when scripted and throws when exhausted', () => {
    const a = syntheticId('UUT', 1);
    const source = createSequentialIdSource([a, a]);
    assert.equal(source(), a);
    assert.equal(source(), a);
    assert.throws(() => source(), RangeError);
    assert.equal(createSequentialIdSource([a])(), a);
  });

  it('each synthetic clock is independent and advances one second per call', () => {
    const c1 = createSyntheticClock(5);
    const c2 = createSyntheticClock(5);
    assert.equal(c1(), '2026-01-01T00:00:05.000Z');
    assert.equal(c1(), '2026-01-01T00:00:06.000Z');
    assert.equal(c2(), '2026-01-01T00:00:05.000Z');
  });

  it('the package source reads no clock, randomness, environment or I/O', () => {
    const dir = path.resolve(__dirname, '../../../../packages/testing/src');
    for (const file of [
      'ids.ts',
      'time.ts',
      'entities.ts',
      'scenarios.ts',
      'types.ts',
      'index.ts',
    ]) {
      const code = readFileSync(path.join(dir, file), 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join('\n');
      assert.doesNotMatch(
        code,
        /Math\.random|Date\.now|new Date\(\)|process\.env|node:fs|crypto\./,
        file,
      );
    }
  });
});

describe('S0-08 entity fixtures', () => {
  it('has exactly the registered fixtures and the approved shapes', () => {
    const fx = buildEntityFixtures();
    assert.deepEqual(Object.keys(fx), [
      'uut.A',
      'uut.B',
      'uut.C',
      'attempt.A1',
      'attempt.A2',
      'attempt.B1',
      'case.A',
      'case.A.after_A1',
      'case.A.linked',
      'link.A1',
      'link.A2',
    ]);
    assert.equal('serialNumber' in fx['uut.B'], false);
    assert.equal('hostname' in fx['uut.B'], false);
    assert.equal(fx['uut.C'].serialNumber, '');
    assert.equal('hostname' in fx['uut.C'], false);
    assert.deepEqual(
      [fx['case.A'].version, fx['case.A.after_A1'].version, fx['case.A.linked'].version],
      [1, 2, 3],
    );
    assert.deepEqual(
      [
        fx['case.A'].links.length,
        fx['case.A.after_A1'].links.length,
        fx['case.A.linked'].links.length,
      ],
      [0, 1, 2],
    );
    assert.equal(fx['attempt.B1'].uut.id, fx['uut.B'].id);
    assert.equal(fx['attempt.A1'].uut.entityType, 'UUT');
    for (const value of Object.values(fx)) {
      for (const [, leaf] of leaves(value))
        assert.notEqual(leaf, null, 'an absent property is omitted, never null');
    }
  });

  it('passes every referential-integrity rule (nested and standalone links)', () => {
    assert.deepEqual(checkEntityIntegrity(buildEntityFixtures()), []);
  });

  it('every symbolic reference has an id except links, and the missing ids resolve to nothing', () => {
    const fx = buildEntityFixtures();
    const known = new Set([
      ...group(fx, 'uut.').map(([, u]) => u['id']),
      ...group(fx, 'attempt.').map(([, a]) => a['id']),
      fx['case.A'].id,
    ]);
    for (const ref of MISSING_ENTITY_REFS) assert.equal(known.has(ENTITY_IDS[ref]), false, ref);
    assert.equal(ENTITY_REFS.length, 14);
    assert.equal(known.size, 7);
  });
});

describe('S0-08 DTO field-path audit against the S0-07 contract source', () => {
  const source = readFileSync(
    path.resolve(__dirname, '../../../../packages/contracts/src/investigation.ts'),
    'utf8',
  );
  const iface = (name: string): Record<string, { type: string; optional: boolean }> => {
    const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1];
    assert.ok(body, `${name} found in the contract source`);
    const out: Record<string, { type: string; optional: boolean }> = {};
    for (const line of body.split('\n')) {
      const m = /^\s+readonly (\w+)(\?)?: ([^;]+);/.exec(line);
      if (m) out[m[1]!] = { type: m[3]!.trim(), optional: m[2] === '?' };
    }
    return out;
  };
  const shapes: Record<string, Record<string, { type: string; optional: boolean }>> = {};
  for (const n of [
    'UutRefDto',
    'UutDto',
    'TestAttemptDto',
    'CaseTestAttemptLinkDto',
    'InvestigationCaseDto',
  ])
    shapes[n] = iface(n);
  const expand = (type: string, prefix = ''): Array<{ path: string; optional: boolean }> =>
    Object.entries(shapes[type]!).flatMap(([field, { type: t, optional }]) => {
      if (shapes[t]) return expand(t, `${prefix}${field}.`);
      if (t.startsWith('readonly ') && t.endsWith('[]'))
        return expand(t.slice(9, -2), `${prefix}${field}[*].`);
      return [{ path: `${prefix}${field}`, optional }];
    });
  const typeOf = (name: string): string =>
    name.startsWith('uut.')
      ? 'UutDto'
      : name.startsWith('attempt.')
        ? 'TestAttemptDto'
        : name.startsWith('case.')
          ? 'InvestigationCaseDto'
          : 'CaseTestAttemptLinkDto';

  it('every fixture has every required DTO path, no path outside the DTO, and the optional paths are exactly as declared', () => {
    const fx = buildEntityFixtures();
    let occurrences = 0;
    const perType: Record<string, number> = {};
    for (const [name, value] of Object.entries(fx)) {
      const type = typeOf(name);
      const dtoPaths = expand(type);
      const present = new Set(leaves(value).map(([p]) => p));
      for (const { path: p, optional } of dtoPaths) {
        const underArray = p.startsWith('links[*]');
        if (
          !present.has(p) &&
          !optional &&
          !(
            underArray &&
            (value as Mutable)['links'] instanceof Array &&
            ((value as Mutable)['links'] as unknown[]).length === 0
          )
        )
          assert.fail(`${name}: required DTO path ${p} is missing`);
      }
      for (const p of present)
        assert.ok(
          dtoPaths.some((d) => d.path === p),
          `${name}: path ${p} is not in ${type}`,
        );
      occurrences += leaves(value).length;
      perType[type] = (perType[type] ?? 0) + leaves(value).length;
    }
    assert.equal(occurrences, 70);
    assert.deepEqual(perType, {
      UutDto: 9,
      TestAttemptDto: 16,
      InvestigationCaseDto: 33,
      CaseTestAttemptLinkDto: 12,
    });
  });
});

describe('S0-08 scenario catalogue structure', () => {
  const scenarios = buildScenarios();

  it('declares exactly the 46 approved scenarios in catalogue order', () => {
    assert.equal(scenarios.length, 46);
    assert.deepEqual(
      scenarios.map((s) => s.id),
      [
        ...['RU-01', 'RU-02', 'RU-03', 'RU-04', 'RU-05', 'RU-06', 'RU-07'],
        ...['GU-01', 'GU-02', 'GU-03', 'GU-04', 'GA-01', 'GA-02', 'GC-01', 'GC-02', 'GC-03'],
        ...['RA-01', 'RA-02', 'RA-03', 'RA-04', 'RA-05', 'RA-06', 'RA-07', 'RA-08'],
        ...['OC-01', 'OC-02', 'OC-03', 'OC-04'],
        ...['LA-01', 'LA-02', 'LA-03', 'LA-04', 'LA-05', 'LA-06'],
        ...['LA-07a', 'LA-07b', 'LA-07c', 'LA-07d', 'LA-07e'],
        ...['LA-08', 'LA-09', 'LA-10', 'LA-11', 'LA-12', 'LA-13', 'LA-14'],
      ],
    );
  });

  it('is structurally consistent: references, classes, outcomes, tags, audit and reachability closure', () => {
    assert.deepEqual(checkScenarios(scenarios), []);
  });

  it('every request references exactly the entities of the specification', () => {
    assert.deepEqual(checkIntendedReferences(scenarios), []);
  });

  it('tags exactly the scenarios that need declared setup: id_collision, version_at_maximum, concurrent_race', () => {
    const tagged = Object.fromEntries(
      scenarios.filter((s) => s.requires).map((s) => [s.id, s.requires]),
    );
    assert.deepEqual(tagged, {
      'RU-07': 'id_collision',
      'RA-08': 'id_collision',
      'OC-04': 'id_collision',
      'LA-11': 'version_at_maximum',
      'LA-12': 'concurrent_race',
    });
    assert.deepEqual(
      scenarios.filter((s) => s.inputKind).map((s) => s.id),
      ['LA-07a', 'LA-07b'],
    );
    assert.equal(scenarios.find((s) => s.id === 'LA-10')!.class, 'cross_uut');
    assert.deepEqual(scenarios.find((s) => s.id === 'LA-07a')!.request, {
      caseId: ENTITY_IDS['case.A'],
      attemptId: ENTITY_IDS['attempt.A1'],
      role: 'INITIAL_FAILURE',
    });
  });

  it('declares no execution result: no response, no snapshot and no golden field', () => {
    for (const s of scenarios) {
      assert.deepEqual(
        Object.keys(s).filter((k) => !['inputKind', 'requires'].includes(k)),
        [
          'id',
          'operation',
          'class',
          'description',
          'principal',
          'correlation',
          'givenEntities',
          'request',
          'outcome',
          'audit',
        ],
        s.id,
      );
    }
  });
});

/** Every object and array reachable from a value, by identity (strings and numbers are immutable and ignored). */
function references(value: unknown, into = new Set<object>()): Set<object> {
  if (value !== null && typeof value === 'object') {
    into.add(value);
    for (const child of Object.values(value)) references(child, into);
  }
  return into;
}
const sharedBetween = (a: Set<object>, b: Set<object>): number =>
  [...a].filter((x) => b.has(x)).length;

describe('S0-08 mutation isolation (no shared mutable references)', () => {
  const outcomeOf = (list: readonly Scenario[], id: string): { kind: string; code?: string } =>
    list.find((s) => s.id === id)!.outcome as { kind: string; code?: string };
  const snapshot = (): string => JSON.stringify(buildScenarios());

  it('no object or array is shared between two scenarios of one build', () => {
    const list = buildScenarios();
    const owners = new Map<object, string>();
    for (const s of list) {
      for (const ref of references(s)) {
        const owner = owners.get(ref);
        assert.equal(owner, undefined, `${s.id} shares a mutable reference with ${owner}`);
        owners.set(ref, s.id);
      }
    }
  });

  it('no object or array is shared between two builds of the scenarios or of the entity fixtures', () => {
    assert.equal(sharedBetween(references(buildScenarios()), references(buildScenarios())), 0);
    assert.equal(
      sharedBetween(references(buildEntityFixtures()), references(buildEntityFixtures())),
      0,
    );
  });

  it('no object or array is shared between the entity fixtures of one build', () => {
    const fx = buildEntityFixtures();
    const owners = new Map<object, string>();
    for (const [name, value] of Object.entries(fx)) {
      for (const ref of references(value)) {
        const owner = owners.get(ref);
        assert.equal(owner, undefined, `${name} shares a mutable reference with ${owner}`);
        owners.set(ref, name);
      }
    }
  });

  it('two successful scenarios and two error scenarios own distinct outcome objects', () => {
    const list = buildScenarios();
    const successes = list.filter((s) => s.outcome.kind === 'success');
    const errors = list.filter((s) => s.outcome.kind === 'error');
    assert.equal(successes.length, 18);
    assert.equal(errors.length, 28);
    assert.notEqual(outcomeOf(list, 'RU-01'), outcomeOf(list, 'RU-02'));
    assert.notEqual(outcomeOf(list, 'GU-02'), outcomeOf(list, 'LA-03'));
    assert.notEqual(outcomeOf(list, 'RU-04'), outcomeOf(list, 'RU-05'));
    assert.equal(new Set(successes.map((s) => s.outcome)).size, successes.length);
    assert.equal(new Set(errors.map((s) => s.outcome)).size, errors.length);
  });

  it('two builds do not share outcome references', () => {
    const first = buildScenarios();
    const second = buildScenarios();
    first.forEach((s, i) => assert.notEqual(s.outcome, second[i]!.outcome, s.id));
  });

  it('mutating one successful outcome affects no other scenario and no fresh build', () => {
    const before = snapshot();
    const list = buildScenarios();
    const mutated = outcomeOf(list, 'RU-01');
    mutated.kind = 'error';
    mutated.code = 'investigation.permission_denied';
    assert.deepEqual(outcomeOf(list, 'RU-02'), { kind: 'success' });
    assert.deepEqual(outcomeOf(list, 'GU-01'), { kind: 'success' });
    assert.equal(list.filter((s) => s.outcome.kind === 'success').length, 17);
    assert.equal(snapshot(), before, 'a fresh build is unaffected');
    mutated.kind = 'success';
    delete mutated.code;
    assert.deepEqual(list, buildScenarios(), 'restored, the mutated build equals a fresh one');
  });

  it('mutating an error outcome, a request, an audit list or a given list affects nothing else', () => {
    interface Writable {
      id: string;
      outcome: { code?: string };
      request: Record<string, unknown> & Array<Record<string, unknown>>;
      audit: string[];
      givenEntities: string[];
    }
    const before = snapshot();
    const list = buildScenarios() as unknown as Writable[];
    const byId = (id: string): Writable => list.find((s) => s.id === id)!;
    byId('RU-04').outcome.code = 'investigation.unauthenticated';
    byId('RU-01').request['serialNumber'] = 'CHANGED';
    byId('RU-01').audit.push('case_opened');
    byId('LA-01').givenEntities.push('uut.C');
    byId('LA-12').request[0]!['expectedVersion'] = 99;
    assert.equal(byId('RU-05').outcome.code, 'investigation.unauthenticated');
    assert.deepEqual(byId('RU-02').audit, ['uut_registered']);
    assert.deepEqual(byId('RU-02').request, {});
    assert.deepEqual(byId('LA-02').givenEntities, ['case.A.after_A1', 'attempt.A1', 'attempt.A2']);
    assert.equal(snapshot(), before, 'a fresh build is unaffected');
  });

  it('mutating a nested link of an entity fixture affects no other fixture or build', () => {
    type Link = { uut: { id: string }; role: string };
    const before = JSON.stringify(buildEntityFixtures());
    const fx = buildEntityFixtures();
    (fx['case.A.linked'].links as unknown as Link[])[0]!.uut.id = 'changed';
    (fx['case.A.after_A1'].links as unknown as Link[])[0]!.role = 'CONTEXT';
    (fx['link.A1'] as unknown as Link).role = 'CONTEXT';
    assert.equal(fx['link.A2'].uut.id, ENTITY_IDS['uut.A']);
    assert.equal(fx['attempt.A1'].uut.id, ENTITY_IDS['uut.A']);
    assert.equal(fx['case.A'].uut.id, ENTITY_IDS['uut.A']);
    assert.equal(fx['case.A.linked'].links[1]!.role, 'RETEST');
    assert.equal(JSON.stringify(buildEntityFixtures()), before);
  });

  it('repeated construction stays deterministic and the catalogue outcomes are unchanged', () => {
    const a = buildScenarios();
    assert.deepEqual(a, buildScenarios());
    assert.deepEqual(a, buildScenarios());
    const expected: Record<string, string> = {};
    for (const s of a) expected[s.id] = s.outcome.kind === 'success' ? 'success' : s.outcome.code;
    assert.equal(Object.keys(expected).length, 46);
    assert.deepEqual(
      Object.entries(expected)
        .filter(([, v]) => v === 'success')
        .map(([k]) => k),
      [
        'RU-01',
        'RU-02',
        'RU-03',
        'GU-01',
        'GU-02',
        'GU-03',
        'GA-01',
        'GA-02',
        'GC-01',
        'GC-02',
        'GC-03',
        'RA-01',
        'RA-02',
        'RA-03',
        'OC-01',
        'LA-01',
        'LA-02',
        'LA-03',
      ],
    );
    assert.equal(expected['LA-12'], 'investigation.concurrency_conflict');
    assert.equal(expected['LA-11'], 'investigation.version_exhausted');
    assert.equal(expected['RU-07'], 'investigation.uut_already_exists');
    assert.equal(expected['LA-10'], 'investigation.uut_mismatch');
  });
});

describe('S0-08 registry runtime immutability', () => {
  const idsBefore = JSON.stringify(ENTITY_IDS);
  const refsBefore = JSON.stringify(ENTITY_REFS);
  const missingBefore = JSON.stringify(MISSING_ENTITY_REFS);
  const entitiesBefore = JSON.stringify(buildEntityFixtures());
  const scenariosBefore = JSON.stringify(buildScenarios());

  /** Runs an attempted mutation. A TypeError (strict mode, frozen target) is expected and swallowed. */
  const attempt = (change: () => unknown): void => {
    try {
      change();
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  };
  /**
   * If a registry were not frozen, the attempts below would corrupt shared module state for every later test.
   * This restores the original contents (a no-op for frozen registries), so a failing assertion cannot leak.
   */
  const restoreIfCorrupted = (): void => {
    const ids = ENTITY_IDS as unknown as Record<string, string>;
    const original = JSON.parse(idsBefore) as Record<string, string>;
    for (const key of Object.keys(ids)) if (!(key in original)) Reflect.deleteProperty(ids, key);
    for (const [key, value] of Object.entries(original))
      if (ids[key] !== value) Reflect.set(ids, key, value);
    for (const [list, before] of [
      [ENTITY_REFS, refsBefore],
      [MISSING_ENTITY_REFS, missingBefore],
    ] as const) {
      if (JSON.stringify(list) !== before && !Object.isFrozen(list)) {
        (list as unknown as string[]).splice(0, list.length, ...(JSON.parse(before) as string[]));
      }
    }
  };
  after(restoreIfCorrupted);

  it('the three registries are frozen at runtime', () => {
    assert.equal(Object.isFrozen(ENTITY_IDS), true);
    assert.equal(Object.isFrozen(ENTITY_REFS), true);
    assert.equal(Object.isFrozen(MISSING_ENTITY_REFS), true);
  });

  it('attempted mutation cannot change the registries', () => {
    try {
      const ids = ENTITY_IDS as unknown as Record<string, string>;
      const refs = ENTITY_REFS as unknown as string[];
      const missing = MISSING_ENTITY_REFS as unknown as string[];
      attempt(() => (ids['uut.A'] = 'changed'));
      attempt(() => (ids['uut.Z'] = 'added'));
      attempt(() => delete ids['uut.B']);
      attempt(() => Object.defineProperty(ids, 'uut.C', { value: 'redefined' }));
      attempt(() => refs.push('uut.Z'));
      attempt(() => (refs[0] = 'changed'));
      attempt(() => refs.pop());
      attempt(() => refs.reverse());
      attempt(() => (refs.length = 0));
      attempt(() => missing.push('missing.extra'));
      attempt(() => missing.splice(0, 1));
      attempt(() => (missing[1] = 'changed'));
      assert.equal(JSON.stringify(ENTITY_IDS), idsBefore);
      assert.equal(JSON.stringify(ENTITY_REFS), refsBefore);
      assert.equal(JSON.stringify(MISSING_ENTITY_REFS), missingBefore);
      assert.equal(Reflect.set(ids, 'uut.A', 'changed'), false);
      assert.equal(Reflect.deleteProperty(ids, 'uut.B'), false);
    } finally {
      restoreIfCorrupted();
    }
  });

  it('names, values, counts and ordering are preserved', () => {
    assert.equal(Object.keys(ENTITY_IDS).length, 12);
    assert.equal(ENTITY_REFS.length, 14);
    assert.deepEqual([...MISSING_ENTITY_REFS], ['missing.uut', 'missing.attempt', 'missing.case']);
    assert.deepEqual(ENTITY_REFS.slice(0, 3), ['uut.A', 'uut.B', 'uut.C']);
    assert.deepEqual(ENTITY_REFS.slice(-3), ['missing.uut', 'missing.attempt', 'missing.case']);
    assert.equal(ENTITY_IDS['uut.A'], syntheticId('UUT', 1));
    assert.equal(ENTITY_IDS['missing.case'], syntheticId('InvestigationCase', 0x900));
  });

  it('entityId and the reference predicates behave as before after attempted mutation', () => {
    try {
      attempt(() => ((ENTITY_IDS as unknown as Record<string, string>)['uut.A'] = 'changed'));
      attempt(() => (ENTITY_REFS as unknown as string[]).push('uut.Z'));
      assert.equal(entityId('uut.A'), syntheticId('UUT', 1));
      assert.equal(entityId('uut.A'), entityId('uut.A'));
      assert.equal(isEntityRef('uut.A'), true);
      assert.equal(isEntityRef('link.A2'), true);
      assert.equal(isEntityRef('missing.case'), true);
      assert.equal(isEntityRef('uut.Z'), false);
      assert.equal(isEntityRef(undefined), false);
      assert.equal(isFixtureEntityRef('uut.A'), true);
      assert.equal(isFixtureEntityRef('missing.uut'), false);
      assert.equal(isFixtureEntityRef('uut.Z'), false);
    } finally {
      restoreIfCorrupted();
    }
  });

  it('later builds are unchanged, structurally valid and still reference-intact', () => {
    try {
      attempt(() => ((ENTITY_IDS as unknown as Record<string, string>)['case.A'] = 'changed'));
      attempt(() => ((ENTITY_REFS as unknown as string[]).length = 0));
    } finally {
      restoreIfCorrupted();
    }
    assert.equal(JSON.stringify(buildEntityFixtures()), entitiesBefore);
    assert.equal(JSON.stringify(buildScenarios()), scenariosBefore);
    assert.deepEqual(checkEntityIntegrity(buildEntityFixtures()), []);
    assert.deepEqual(checkScenarios(buildScenarios()), []);
    assert.deepEqual(checkIntendedReferences(buildScenarios()), []);
    assert.equal(buildScenarios().length, 46);
    assert.deepEqual(Object.keys(buildEntityFixtures()).length, 11);
  });

  it('the registries are not part of any build: no registry object is reachable from a built fixture or scenario', () => {
    const registries = new Set<object>([ENTITY_IDS, ENTITY_REFS, MISSING_ENTITY_REFS]);
    for (const built of [buildEntityFixtures(), buildScenarios()]) {
      for (const ref of references(built)) assert.equal(registries.has(ref), false);
    }
  });
});

describe('S0-08 structure mutation checks (each must be detected)', () => {
  const detected = (errors: string[], pattern: RegExp): void =>
    assert.ok(
      errors.some((e) => pattern.test(e)),
      `expected ${pattern}; got ${JSON.stringify(errors)}`,
    );
  const withFixtures = (change: (fx: Record<string, Mutable>) => void): string[] => {
    const fx = clone(buildEntityFixtures()) as unknown as Record<string, Mutable>;
    change(fx);
    return checkEntityIntegrity(fx as unknown as Fixtures);
  };
  const withScenarios = (id: string, change: (s: Record<string, unknown>) => void): string[] => {
    const list = clone(buildScenarios()) as unknown as Array<Record<string, unknown>>;
    change(list.find((s) => s['id'] === id)!);
    return checkScenarios(list as unknown as Scenario[]);
  };
  const link = (fx: Record<string, Mutable>, name: string, index = 0): Mutable =>
    (fx[name]!['links'] as Mutable[])[index]!;

  it('breaks a reference (an attempt of a missing UUT)', () => {
    detected(
      withFixtures(
        (fx) => ((fx['attempt.A1']!['uut'] as Mutable)['id'] = ENTITY_IDS['missing.uut']),
      ),
      /dangling uut/,
    );
  });
  it('duplicates an id', () => {
    detected(
      withFixtures((fx) => (fx['uut.B']!['id'] = fx['uut.A']!['id'])),
      /duplicate entity id/,
    );
  });
  it('makes a timestamp non-increasing, and an impossible calendar instant', () => {
    detected(
      withFixtures((fx) => (fx['uut.B']!['createdAt'] = fx['uut.A']!['createdAt'])),
      /uut times/,
    );
    detected(
      withFixtures((fx) => (fx['uut.A']!['createdAt'] = '2026-02-30T00:00:00.000Z')),
      /bad timestamp/,
    );
  });
  it('breaks a nested reference inside an InvestigationCase link', () => {
    detected(
      withFixtures((fx) => (link(fx, 'case.A.linked')['caseId'] = ENTITY_IDS['missing.case'])),
      /link caseId differs/,
    );
    detected(
      withFixtures((fx) => (link(fx, 'case.A.linked', 1)['attemptId'] = ENTITY_IDS['attempt.B1'])),
      /link crosses UUTs/,
    );
    detected(
      withFixtures(
        (fx) => (link(fx, 'case.A.after_A1')['attemptId'] = ENTITY_IDS['missing.attempt']),
      ),
      /link attempt missing/,
    );
  });
  it('breaks integrity between a standalone link and its case or attempt', () => {
    detected(
      withFixtures(
        (fx) => (fx['link.A1'] = { ...fx['link.A1']!, caseId: ENTITY_IDS['missing.case'] }),
      ),
      /caseId references no case fixture/,
    );
    detected(
      withFixtures(
        (fx) => (fx['link.A2'] = { ...fx['link.A2']!, attemptId: ENTITY_IDS['missing.attempt'] }),
      ),
      /attemptId references no attempt fixture/,
    );
    detected(
      withFixtures(
        (fx) => (fx['link.A2'] = { ...fx['link.A2']!, attemptId: ENTITY_IDS['attempt.B1'] }),
      ),
      /uut differs from the referenced attempt uut/,
    );
    detected(
      withFixtures((fx) => (fx['link.A1'] = { ...fx['link.A1']!, role: 'SUPPORTING' })),
      /not equal to a nested link/,
    );
  });
  it('makes a missing id resolve to an existing entity', () => {
    detected(
      withFixtures((fx) => (fx['uut.C']!['id'] = ENTITY_IDS['missing.uut'])),
      /resolves to an existing entity/,
    );
  });
  it('drops a requires tag, or adds one that no outcome needs', () => {
    detected(
      withScenarios('RU-07', (s) => delete s['requires']),
      /requires undefined but the outcome needs id_collision/,
    );
    detected(
      withScenarios('LA-11', (s) => delete s['requires']),
      /needs version_at_maximum/,
    );
    detected(
      withScenarios('LA-01', (s) => (s['requires'] = 'id_collision')),
      /requires id_collision but the outcome needs undefined/,
    );
  });
  it('uses the invalid-by-type escape in an ordinary scenario, or drops it from LA-07a', () => {
    detected(
      withScenarios('LA-01', (s) => (s['inputKind'] = 'invalid_by_type')),
      /invalid_by_type outside/,
    );
    detected(
      withScenarios('LA-07a', (s) => delete s['inputKind']),
      /invalid_by_type outside/,
    );
  });
  it('breaks a scenario reference or leaves the reachability closure', () => {
    detected(
      withScenarios('GU-01', (s) => ((s['request'] as Mutable)['id'] = syntheticId('UUT', 77))),
      /resolves to no registry entity/,
    );
    detected(
      withScenarios('LA-01', (s) => (s['givenEntities'] = ['case.A'])),
      /attempt attempt.A1 is not given/,
    );
    detected(
      withScenarios('LA-04', (s) => (s['givenEntities'] = ['attempt.A1'])),
      /the case is not given/,
    );
    detected(
      withScenarios('LA-01', (s) => (s['givenEntities'] = ['case.A', 'attempt.A1', 'nope'])),
      /unknown givenEntities ref/,
    );
  });
  it('fails when a reference names the wrong entity (intended-entity check)', () => {
    const list = clone(buildScenarios()) as unknown as Array<Record<string, unknown>>;
    (list.find((s) => s['id'] === 'LA-02')!['request'] as Mutable)['attemptId'] =
      ENTITY_IDS['attempt.A1'];
    assert.ok(
      checkIntendedReferences(list as unknown as Scenario[]).some((e) =>
        /LA-02: attemptId does not name attempt.A2/.test(e),
      ),
    );
  });
  it('detects a class that disagrees with its outcome, an audit category on a read, and a duplicate scenario id', () => {
    detected(
      withScenarios('LA-04', (s) => (s['class'] = 'valid')),
      /valid scenario with an error outcome/,
    );
    detected(
      withScenarios('GU-01', (s) => (s['audit'] = ['uut_registered'])),
      /a read has an audit category/,
    );
    detected(
      withScenarios('LA-01', (s) => (s['audit'] = [])),
      /expected 1 audit categories/,
    );
    const list = clone(buildScenarios()) as unknown as Array<Record<string, unknown>>;
    list[1]!['id'] = 'RU-01';
    assert.ok(
      checkScenarios(list as unknown as Scenario[]).some((e) => /duplicate scenario id/.test(e)),
    );
  });
});
