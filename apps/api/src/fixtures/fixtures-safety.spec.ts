import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ENTITY_IDS,
  buildEntityFixtures,
  buildScenarios,
  isEntityRef,
  syntheticId,
  type EntityFixtures,
  type Scenario,
} from '@sdris/testing';

/**
 * S0-08 field-aware safety scan and classification matrix (specification 9.1 and 9.2). The scan is test-local
 * code: it shows that the fixtures conform to the policy, not that a value is not real, which is why a marker is
 * required on the free-text fields. It is not production runtime validation and claims no wire conformance.
 */

type Json = Record<string, unknown>;
const MAX_VERSION = 2147483647;
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SCENARIO_ID = /^[A-Z]{2}-\d{2}[a-z]?$/;
const ROLES = ['INITIAL_FAILURE', 'RETEST', 'SUPPORTING', 'CONTEXT'];
const STAGES = ['IST', 'SAT'];
const OPERATIONS = [
  'registerUut',
  'getUut',
  'registerTestAttempt',
  'getTestAttempt',
  'openCase',
  'getCase',
  'linkAttempt',
];
const CLASSES = [
  'valid',
  'invalid_input',
  'access',
  'missing_entity',
  'duplicate',
  'conflict',
  'cross_uut',
  'exhaustion',
];
const PRINCIPALS = ['fixture-engineer', 'fixture-reader', 'fixture-automation', 'none'];
const AUDIT = ['uut_registered', 'test_attempt_registered', 'case_opened', 'attempt_linked'];
const REQUIRES = ['id_collision', 'version_at_maximum', 'concurrent_race'];
const ERROR_CODES = [
  'unauthenticated',
  'invalid_request_context',
  'permission_denied',
  'invalid_link_role',
  'invalid_test_stage',
  'invalid_expected_version',
  'uut_mismatch',
  'case_not_found',
  'uut_not_found',
  'attempt_not_found',
  'case_already_exists',
  'uut_already_exists',
  'attempt_already_exists',
  'concurrency_conflict',
  'version_exhausted',
].map((c) => `investigation.${c}`);
const FORBIDDEN_KEYS = [
  'actor',
  'handle',
  'credential',
  'token',
  'permissions',
  'secret',
  'password',
];

const idKind = (id: string): string | undefined =>
  ({ '1': 'UUT', '2': 'TestAttempt', '3': 'InvestigationCase' })[id.at(-12) ?? ''];
const FIXTURE_IDS = new Set(
  Object.entries(ENTITY_IDS)
    .filter(([ref]) => !ref.startsWith('missing.'))
    .map(([, id]) => id),
);
const MISSING_IDS = new Set(
  Object.entries(ENTITY_IDS)
    .filter(([ref]) => ref.startsWith('missing.'))
    .map(([, id]) => id),
);

// ---- classification rules ---------------------------------------------------------------------------------------

type Context = { scenarioId?: string };
type Rule = { cls: string; ok: (value: unknown, ctx: Context) => boolean };

const referenceOf = (kind: string, allowMissing: boolean): Rule => ({
  cls: 'identifier',
  ok: (v) =>
    typeof v === 'string' &&
    UUIDV7.test(v) &&
    idKind(v) === kind &&
    (FIXTURE_IDS.has(v) || (allowMissing && MISSING_IDS.has(v))),
});
const timestamp: Rule = {
  cls: 'timestamp',
  ok: (v) => typeof v === 'string' && ISO_UTC.test(v) && new Date(v).toISOString() === v,
};
const uutLiteral: Rule = { cls: 'structural literal', ok: (v) => v === 'UUT' };
const stage: Rule = {
  cls: 'closed vocabulary',
  ok: (v) => typeof v === 'string' && STAGES.includes(v),
};
const role: Rule = {
  cls: 'closed vocabulary',
  ok: (v) => typeof v === 'string' && ROLES.includes(v),
};
const marked = (prefix: string, emptyAllowed: (ctx: Context) => boolean = () => false): Rule => ({
  cls: 'marked free text',
  ok: (v, ctx) =>
    typeof v === 'string' &&
    ((v === '' && emptyAllowed(ctx)) || (v !== '' && v.startsWith(prefix))),
});
const integer: Rule = {
  cls: 'integer',
  ok: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_VERSION,
};

/** Entity leaf paths of the four S0-07 DTO shapes, path-specific (never a wildcard). `fixture` is the entity name. */
function entityRules(fixture: string): Record<string, Rule> {
  const ownKind = fixture.startsWith('uut.')
    ? 'UUT'
    : fixture.startsWith('attempt.')
      ? 'TestAttempt'
      : 'InvestigationCase';
  const ref = (kind: string): Rule => referenceOf(kind, false);
  return {
    id: ref(ownKind),
    serialNumber: marked('SYNTH-', () => fixture === 'uut.C'),
    hostname: marked('synth-'),
    externalExecutionReference: marked('SYNTH-'),
    createdAt: timestamp,
    registeredAt: timestamp,
    openedAt: timestamp,
    linkedAt: timestamp,
    stage,
    role,
    version: integer,
    'uut.entityType': uutLiteral,
    'uut.id': ref('UUT'),
    caseId: ref('InvestigationCase'),
    attemptId: ref('TestAttempt'),
    'links[*].caseId': ref('InvestigationCase'),
    'links[*].attemptId': ref('TestAttempt'),
    'links[*].uut.entityType': uutLiteral,
    'links[*].uut.id': ref('UUT'),
    'links[*].role': role,
    'links[*].linkedAt': timestamp,
  };
}

const NEGATIVES: Array<{
  id: string;
  path: string;
  value: unknown;
  absent?: boolean;
  cls: string;
  code: string;
}> = [
  {
    id: 'RA-04',
    path: 'request.stage',
    value: 'FCT',
    cls: 'invalid_input',
    code: 'investigation.invalid_test_stage',
  },
  {
    id: 'RA-05',
    path: 'request.stage',
    value: 'ist',
    cls: 'invalid_input',
    code: 'investigation.invalid_test_stage',
  },
  {
    id: 'LA-06',
    path: 'request.role',
    value: 'ROOT_CAUSE',
    cls: 'invalid_input',
    code: 'investigation.invalid_link_role',
  },
  {
    id: 'LA-07a',
    path: 'request.expectedVersion',
    value: undefined,
    absent: true,
    cls: 'invalid_input',
    code: 'investigation.invalid_expected_version',
  },
  {
    id: 'LA-07b',
    path: 'request.expectedVersion',
    value: '1',
    cls: 'invalid_input',
    code: 'investigation.invalid_expected_version',
  },
  {
    id: 'LA-07c',
    path: 'request.expectedVersion',
    value: 1.5,
    cls: 'invalid_input',
    code: 'investigation.invalid_expected_version',
  },
  {
    id: 'LA-07d',
    path: 'request.expectedVersion',
    value: 0,
    cls: 'invalid_input',
    code: 'investigation.invalid_expected_version',
  },
  {
    id: 'LA-07e',
    path: 'request.expectedVersion',
    value: 2147483648,
    cls: 'invalid_input',
    code: 'investigation.invalid_expected_version',
  },
];

const closedSet = (allowed: string[]): Rule => ({
  cls: 'closed set',
  ok: (v) => typeof v === 'string' && allowed.includes(v),
});
const metadata = (allowed: string[]): Rule => ({
  cls: 'scenario metadata',
  ok: (v) => typeof v === 'string' && allowed.includes(v),
});

const SCENARIO_RULES: Record<string, Rule> = {
  id: { cls: 'scenario metadata', ok: (v) => typeof v === 'string' && SCENARIO_ID.test(v) },
  operation: metadata(OPERATIONS),
  class: metadata(CLASSES),
  principal: metadata(PRINCIPALS),
  correlation: metadata(['valid', 'invalid']),
  description: { cls: 'prose', ok: (v) => typeof v === 'string' && v.length > 0 },
  inputKind: {
    cls: 'request discriminant',
    ok: (v, c) => v === 'invalid_by_type' && ['LA-07a', 'LA-07b'].includes(c.scenarioId ?? ''),
  },
  'givenEntities[*]': { cls: 'symbolic reference', ok: (v) => isEntityRef(v) },
  'outcome.kind': closedSet(['success', 'error']),
  'outcome.code': closedSet(ERROR_CODES),
  'audit[*]': closedSet(AUDIT),
  requires: closedSet(REQUIRES),
  'request.id': { cls: 'identifier', ok: () => false }, // replaced per kind below
  'request.serialNumber': marked('SYNTH-', (c) => c.scenarioId === 'RU-03'),
  'request.hostname': marked('synth-'),
  'request.externalExecutionReference': marked('SYNTH-'),
  'request.stage': stage,
  'request.role': role,
  'request.expectedVersion': integer,
  'request.uut.entityType': uutLiteral,
  'request.uut.id': referenceOf('UUT', true),
  'request.uutId': referenceOf('UUT', true),
  'request.caseId': referenceOf('InvestigationCase', true),
  'request.attemptId': referenceOf('TestAttempt', true),
};
const REQUEST_ID_KIND: Record<string, string> = {
  getUut: 'UUT',
  getTestAttempt: 'TestAttempt',
  getCase: 'InvestigationCase',
};
const REQUIRED_FIELDS: Record<string, string[]> = {
  registerUut: [],
  getUut: ['id'],
  getTestAttempt: ['id'],
  getCase: ['id'],
  registerTestAttempt: ['uutId', 'stage'],
  openCase: ['uut'],
  linkAttempt: ['caseId', 'attemptId', 'role', 'expectedVersion'],
};

// ---- the scan ---------------------------------------------------------------------------------------------------

function leafPaths(value: unknown, prefix = ''): Array<[string, unknown]> {
  if (Array.isArray(value)) return value.flatMap((item) => leafPaths(item, `${prefix}[*]`));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) =>
      leafPaths(v, prefix === '' ? k : `${prefix}.${k}`),
    );
  }
  return [[prefix, value]];
}

function prohibitedText(value: string): string | undefined {
  if (/@/.test(value)) return 'an @ address';
  if (/(https?:\/\/|www\.|\w+\.(com|net|org|io)\b)/i.test(value)) return 'a URL';
  if (/\b\d{1,3}(\.\d{1,3}){3}\b/.test(value)) return 'an IP address';
  if (/\b(password|passwd|secret|token|bearer|api[-_ ]?key|credential)/i.test(value))
    return 'credential-like text';
  if (/\bprod(uction)?[-_.]/i.test(value)) return 'a production host name';
  return undefined;
}

interface ScanResult {
  violations: string[];
  counts: Record<string, number>;
  scenarioOccurrences: number;
  entityOccurrences: number;
}

function scan(
  entities: EntityFixtures,
  scenarios: readonly Scenario[],
  options: { entityRules?: (fixture: string) => Record<string, Rule> } = {},
): ScanResult {
  const violations: string[] = [];
  const counts: Record<string, number> = {};
  let scenarioOccurrences = 0;
  let entityOccurrences = 0;
  const count = (cls: string): void => void (counts[cls] = (counts[cls] ?? 0) + 1);
  const rulesFor = options.entityRules ?? entityRules;

  // entity fixtures: every leaf of every fixture, with its path
  for (const [name, fixture] of Object.entries(entities)) {
    const rules = rulesFor(name);
    for (const [path, value] of leafPaths(fixture)) {
      entityOccurrences += 1;
      const rule = rules[path];
      if (rule === undefined) violations.push(`${name}: unclassified path ${path}`);
      else if (!rule.ok(value, {})) violations.push(`${name}: ${path} violates ${rule.cls}`);
      else count(rule.cls);
      checkText(`${name}.${path}`, path, value, violations);
    }
  }

  // scenarios: every field, with its path, plus the absent-field condition
  const seen = new Set<string>();
  for (const s of scenarios) {
    const where = String((s as unknown as Json)['id']);
    if (seen.has(where)) violations.push(`${where}: duplicate scenario id`);
    seen.add(where);
    const ctx: Context = { scenarioId: where };
    const plain = s as unknown as Json;
    const negative = NEGATIVES.find((n) => n.id === where);
    const outcome = plain['outcome'] as { kind?: string; code?: string } | undefined;
    const requests = Array.isArray(plain['request'])
      ? (plain['request'] as Json[])
      : [plain['request'] as Json];
    for (const [rawPath, value] of leafPaths(plain)) {
      scenarioOccurrences += 1;
      const path = rawPath.replace(/^request\[\*\]/, 'request');
      let rule: Rule | undefined = SCENARIO_RULES[path];
      if (path === 'request.id') {
        const kind = REQUEST_ID_KIND[String(plain['operation'])];
        rule = kind ? referenceOf(kind, true) : undefined;
      }
      if (rule === undefined) {
        violations.push(`${where}: unclassified path ${rawPath}`);
      } else if (rule.ok(value, ctx)) {
        count(rule.cls);
      } else if (
        negative !== undefined &&
        !negative.absent &&
        negative.path === path &&
        Object.is(negative.value, value) &&
        negative.cls === plain['class'] &&
        negative.code === outcome?.code
      ) {
        count('registered negative literal'); // all five agree: id, path, class, expected code, value
      } else {
        violations.push(`${where}: ${rawPath} violates ${rule.cls}`);
      }
      checkText(`${where}.${rawPath}`, path, value, violations);
    }
    // the absent-field condition: required request fields are present unless the registry says absent
    for (const r of requests) {
      for (const field of REQUIRED_FIELDS[String(plain['operation'])] ?? []) {
        if (field in r) continue;
        if (
          negative?.absent &&
          negative.path === `request.${field}` &&
          negative.cls === plain['class'] &&
          negative.code === outcome?.code
        ) {
          scenarioOccurrences += 1;
          count('registered absence');
        } else violations.push(`${where}: required field request.${field} is absent`);
      }
    }
    if (negative?.absent && requests.some((r) => 'expectedVersion' in r))
      violations.push(`${where}: registered absence is present`);
  }
  return { violations, counts, scenarioOccurrences, entityOccurrences };
}

function checkText(label: string, path: string, value: unknown, violations: string[]): void {
  for (const segment of path.split(/[.[\]*]+/).filter(Boolean)) {
    if (FORBIDDEN_KEYS.includes(segment.toLowerCase()))
      violations.push(`${label}: forbidden key ${segment}`);
  }
  if (typeof value === 'string') {
    const found = prohibitedText(value);
    if (found) violations.push(`${label}: prohibited content (${found})`);
  }
}

const baseline = (): { entities: EntityFixtures; scenarios: Scenario[] } => ({
  entities: buildEntityFixtures(),
  scenarios: structuredClone(buildScenarios()) as Scenario[],
});

function scanWith(
  change: (b: { entities: EntityFixtures; scenarios: Scenario[] }) => void,
  options?: Parameters<typeof scan>[2],
): string[] {
  const b = baseline();
  change(b);
  return scan(b.entities, b.scenarios, options).violations;
}
const scenarioNamed = (b: { scenarios: Scenario[] }, id: string): Json =>
  b.scenarios.find((s) => s.id === id) as unknown as Json;
const requestOf = (b: { scenarios: Scenario[] }, id: string): Json =>
  scenarioNamed(b, id)['request'] as Json;
const entityNamed = (b: { entities: EntityFixtures }, name: string): Json =>
  (b.entities as unknown as Record<string, Json>)[name]!;

// ---- tests ------------------------------------------------------------------------------------------------------

describe('S0-08 classification matrix over the approved fixtures', () => {
  const { entities, scenarios } = { entities: buildEntityFixtures(), scenarios: buildScenarios() };
  const result = scan(entities, scenarios);

  it('classifies every field of all 46 scenarios and every leaf of the four entity fixture types', () => {
    assert.deepEqual(result.violations, []);
    assert.equal(scenarios.length, 46);
    assert.equal(Object.keys(entities).length, 11);
    assert.equal(
      Object.values(entities).reduce(
        (n, e) => n + ('links' in e ? (e.links as unknown[]).length : 0),
        0,
      ),
      3,
      'three nested link elements',
    );
    assert.equal(result.entityOccurrences, 70);
    assert.equal(
      result.counts['identifier']! +
        result.counts['timestamp']! +
        result.counts['structural literal']! +
        result.counts['closed vocabulary']! +
        result.counts['marked free text']! +
        result.counts['integer']! +
        result.counts['scenario metadata']! +
        result.counts['prose']! +
        result.counts['request discriminant']! +
        result.counts['symbolic reference']! +
        result.counts['closed set']! +
        (result.counts['registered negative literal'] ?? 0) +
        (result.counts['registered absence'] ?? 0),
      result.entityOccurrences + result.scenarioOccurrences,
      'every occurrence is counted in exactly one class',
    );
  });

  it('reports the matrix counts (scenarios, entity fixtures and total classified occurrences stay distinct)', () => {
    // These numbers are the measured result of the test-local scan over the implemented data. They include the scenario `id`
    // and `description` fields that the specification's scratch estimate did not count (46 + 46 occurrences).
    assert.equal(result.entityOccurrences, 70);
    assert.equal(result.scenarioOccurrences, SCENARIO_OCCURRENCES);
    assert.equal(result.entityOccurrences + result.scenarioOccurrences, SCENARIO_OCCURRENCES + 70);
    assert.equal(result.counts['registered negative literal'], 7);
    assert.equal(result.counts['registered absence'], 1);
    assert.equal(
      result.counts['marked free text'],
      4 + 4,
      'four marked request values (one is the empty serial of RU-03) and four entity values (one is the empty serial of uut.C)',
    );
  });

  it('accepts the documented empty serial, ordinary values in every class, and the registered negatives', () => {
    const ru03 = scenarios.find((s) => s.id === 'RU-03')!;
    assert.deepEqual(ru03.request, { serialNumber: '' });
    assert.equal(entities['uut.C'].serialNumber, '');
    for (const id of ['LA-04', 'LA-03', 'LA-05', 'LA-11']) {
      assert.ok(scenarios.some((s) => s.id === id));
    }
    assert.deepEqual(scan(entities, scenarios).violations, []);
  });

  it('contains no forbidden key or identity capability anywhere', () => {
    const everything = JSON.stringify({ entities, scenarios });
    for (const key of FORBIDDEN_KEYS)
      assert.doesNotMatch(everything, new RegExp(`"${key}"`, 'i'), key);
    assert.doesNotMatch(everything, /ActorHandle|issuer|resolver/i);
  });
});

// measured by the scan above; asserted so a silent change of the data or the rules is noticed
const SCENARIO_OCCURRENCES = 536;

describe('S0-08 safety scan mutation checks (each must be detected)', () => {
  const detected = (violations: string[], pattern: RegExp): void =>
    assert.ok(
      violations.some((v) => pattern.test(v)),
      `expected ${pattern}; got ${JSON.stringify(violations)}`,
    );
  const clean = (violations: string[]): void => assert.deepEqual(violations, []);

  describe('ordinary values are classified independently of the scenario class', () => {
    it('accepts a valid stage in a non-valid scenario and a valid role or version in a conflict scenario', () => {
      clean(scanWith((b) => (requestOf(b, 'RA-06')['stage'] = 'SAT')));
      clean(scanWith((b) => (requestOf(b, 'LA-04')['role'] = 'RETEST')));
      clean(scanWith((b) => (requestOf(b, 'LA-04')['expectedVersion'] = 3)));
    });
    it('rejects an invalid stage in a valid scenario, an unrelated invalid scenario and a missing_entity scenario', () => {
      for (const id of ['RA-01', 'RA-05', 'RA-06'] as const) {
        detected(
          scanWith((b) => (requestOf(b, id)['stage'] = 'FCT')),
          new RegExp(`${id}: request.stage violates`),
        );
      }
    });
  });

  describe('registered negative literals need all five agreements', () => {
    it('rejects a negative literal in another scenario or field', () => {
      detected(
        scanWith((b) => (requestOf(b, 'LA-01')['role'] = 'ROOT_CAUSE')),
        /LA-01: request.role violates/,
      );
      detected(
        scanWith((b) => (requestOf(b, 'RA-05')['stage'] = 'FCT')),
        /RA-05: request.stage violates/,
      );
      detected(
        scanWith((b) => (requestOf(b, 'LA-07c')['expectedVersion'] = 0)),
        /LA-07c: request.expectedVersion violates/,
      );
    });
    it('rejects a negative literal under a wrong class, expected error code or scenario id', () => {
      detected(
        scanWith((b) => (scenarioNamed(b, 'RA-04')['class'] = 'conflict')),
        /RA-04: request.stage violates/,
      );
      detected(
        scanWith(
          (b) =>
            (scenarioNamed(b, 'LA-06')['outcome'] = {
              kind: 'error',
              code: 'investigation.invalid_test_stage',
            }),
        ),
        /LA-06: request.role violates/,
      );
      detected(
        scanWith((b) => (scenarioNamed(b, 'LA-06')['id'] = 'LA-99')),
        /LA-99: request.role violates/,
      );
    });
    it('rejects a missing required field unless the registry names the absence, and an absence that is not registered', () => {
      detected(
        scanWith((b) => delete requestOf(b, 'LA-01')['expectedVersion']),
        /LA-01: required field request.expectedVersion is absent/,
      );
      detected(
        scanWith((b) => delete requestOf(b, 'LA-07c')['expectedVersion']),
        /LA-07c: required field/,
      );
      detected(
        scanWith((b) => (requestOf(b, 'LA-07a')['expectedVersion'] = 1)),
        /LA-07a/,
      );
    });
  });

  describe('classes and discriminants', () => {
    it('rejects an unclassified request field, a class outside the set and an unclassified metadata string', () => {
      detected(
        scanWith((b) => (requestOf(b, 'RA-01')['note'] = 'x')),
        /RA-01: unclassified path request.note/,
      );
      detected(
        scanWith((b) => (scenarioNamed(b, 'RA-01')['class'] = 'exploratory')),
        /RA-01: class violates/,
      );
      detected(
        scanWith((b) => (scenarioNamed(b, 'RA-01')['label'] = 'x')),
        /RA-01: unclassified path label/,
      );
    });
    it('rejects inputKind invalid_by_type on any scenario other than LA-07a and LA-07b', () => {
      detected(
        scanWith((b) => (scenarioNamed(b, 'LA-07c')['inputKind'] = 'invalid_by_type')),
        /LA-07c: inputKind violates/,
      );
      clean(scanWith(() => undefined));
    });
    it('rejects an unknown symbolic reference and an unknown error code or audit category', () => {
      detected(
        scanWith((b) => ((scenarioNamed(b, 'GU-01')['givenEntities'] as string[])[0] = 'uut.Z')),
        /givenEntities\[\*\] violates/,
      );
      detected(
        scanWith(
          (b) =>
            (scenarioNamed(b, 'RU-04')['outcome'] = {
              kind: 'error',
              code: 'investigation.teapot',
            }),
        ),
        /outcome.code violates/,
      );
      detected(
        scanWith((b) => (scenarioNamed(b, 'RU-01')['audit'] = ['uut_deleted'])),
        /audit\[\*\] violates/,
      );
    });
    it('rejects a request id of the wrong kind or one that resolves to nothing', () => {
      detected(
        scanWith((b) => (requestOf(b, 'GU-01')['id'] = ENTITY_IDS['attempt.A1'])),
        /GU-01: request.id violates/,
      );
      detected(
        scanWith((b) => (requestOf(b, 'GU-01')['id'] = syntheticId('UUT', 77))),
        /GU-01: request.id violates/,
      );
      detected(
        scanWith((b) => (requestOf(b, 'GU-01')['id'] = 'not-a-uuid')),
        /GU-01: request.id violates/,
      );
    });
  });

  describe('prohibited free text and identity capabilities', () => {
    it('rejects a non-empty serial without the marker, and the empty serial outside RU-03', () => {
      detected(
        scanWith((b) => (requestOf(b, 'RU-01')['serialNumber'] = 'ABC123456')),
        /RU-01: request.serialNumber violates/,
      );
      detected(
        scanWith((b) => (requestOf(b, 'RU-02')['serialNumber'] = '')),
        /RU-02: request.serialNumber violates/,
      );
      detected(
        scanWith((b) => (entityNamed(b, 'uut.A')['serialNumber'] = 'ABC123456')),
        /uut.A: serialNumber violates/,
      );
      detected(
        scanWith((b) => (entityNamed(b, 'uut.B')['serialNumber'] = '')),
        /uut.B: unclassified path|uut.B: serialNumber violates/,
      );
    });
    it('rejects a production-style host name, an @ address, a URL, an IP address and credential-like text', () => {
      detected(
        scanWith((b) => (requestOf(b, 'RU-01')['hostname'] = 'prod-db-01')),
        /RU-01: request.hostname violates/,
      );
      detected(
        scanWith((b) => (scenarioNamed(b, 'RU-01')['description'] = 'mail a@example.test')),
        /prohibited content \(an @ address\)/,
      );
      detected(
        scanWith((b) => (scenarioNamed(b, 'RU-01')['description'] = 'see https://example.test/x')),
        /a URL/,
      );
      detected(
        scanWith((b) => (scenarioNamed(b, 'RU-01')['description'] = 'host 10.0.0.1')),
        /an IP address/,
      );
      detected(
        scanWith((b) => (scenarioNamed(b, 'RU-01')['description'] = 'the password is x')),
        /credential-like text/,
      );
      detected(
        scanWith((b) => (requestOf(b, 'RU-01')['hostname'] = 'synth-prod-host')),
        /request.hostname/,
      );
    });
    it('rejects every forbidden identity key at any depth', () => {
      for (const key of FORBIDDEN_KEYS) {
        detected(
          scanWith((b) => (scenarioNamed(b, 'RU-01')[key] = 'x')),
          new RegExp(`forbidden key ${key}`),
        );
        detected(
          scanWith((b) => (requestOf(b, 'RU-01')[key] = 'x')),
          new RegExp(`forbidden key ${key}`),
        );
        detected(
          scanWith((b) => (entityNamed(b, 'uut.A')[key] = 'x')),
          new RegExp(`forbidden key ${key}`),
        );
      }
    });
  });

  describe('entity fixtures: every leaf of the four DTO shapes', () => {
    it('detects the removal of the classification of entity-side uut.id', () => {
      const without = (drop: string[]) => (fixture: string) =>
        Object.fromEntries(
          Object.entries(entityRules(fixture)).filter(([path]) => !drop.includes(path)),
        );
      const violations = scanWith(() => undefined, { entityRules: without(['uut.id']) });
      detected(violations, /attempt.A1: unclassified path uut.id/);
      detected(violations, /case.A.linked: unclassified path uut.id/);
      detected(violations, /link.A1: unclassified path uut.id/);
      assert.equal(
        violations.filter((v) => /unclassified path .*uut\.id/.test(v)).length,
        8 /* entity-side only: 3 attempts, 3 cases, 2 links */,
      );
      const nested = scanWith(() => undefined, { entityRules: without(['links[*].uut.id']) });
      assert.equal(nested.filter((v) => /links\[\*\]\.uut\.id/.test(v)).length, 3);
    });
    it('detects the removal of the standalone caseId and attemptId classification', () => {
      const without = (path: string) => (fixture: string) =>
        Object.fromEntries(Object.entries(entityRules(fixture)).filter(([p]) => p !== path));
      for (const path of ['caseId', 'attemptId']) {
        const v = scanWith(() => undefined, { entityRules: without(path) });
        assert.deepEqual(v.sort(), [
          `link.A1: unclassified path ${path}`,
          `link.A2: unclassified path ${path}`,
        ]);
      }
      for (const path of ['links[*].caseId', 'links[*].attemptId']) {
        assert.equal(scanWith(() => undefined, { entityRules: without(path) }).length, 3);
      }
    });
    it('rejects an invalid UUIDv7 in a nested, standalone or top-level identifier', () => {
      detected(
        scanWith((b) => ((entityNamed(b, 'attempt.A1')['uut'] as Json)['id'] = 'nope')),
        /attempt.A1: uut.id violates identifier/,
      );
      detected(
        scanWith(
          (b) =>
            (((entityNamed(b, 'case.A.linked')['links'] as Json[])[0]!['uut'] as Json)['id'] =
              'nope'),
        ),
        /case.A.linked: links\[\*\].uut.id violates/,
      );
      detected(
        scanWith((b) => (entityNamed(b, 'link.A1')['caseId'] = 'nope')),
        /link.A1: caseId violates identifier/,
      );
      detected(
        scanWith(
          (b) => (entityNamed(b, 'link.A2')['attemptId'] = '0190a5b1-0000-4000-8000-200000000002'),
        ),
        /link.A2: attemptId violates/,
      );
      detected(
        scanWith((b) => (entityNamed(b, 'uut.A')['id'] = ENTITY_IDS['missing.uut'])),
        /uut.A: id violates identifier/,
      );
      detected(
        scanWith((b) => (entityNamed(b, 'uut.A')['id'] = ENTITY_IDS['attempt.A1'])),
        /uut.A: id violates identifier/,
      );
    });
    it('rejects a reference of the wrong kind (an attempt id where a case id belongs)', () => {
      detected(
        scanWith((b) => (entityNamed(b, 'link.A1')['caseId'] = ENTITY_IDS['attempt.A1'])),
        /link.A1: caseId violates/,
      );
    });
    it('rejects a uut.entityType other than UUT, nested or not', () => {
      detected(
        scanWith((b) => ((entityNamed(b, 'case.A')['uut'] as Json)['entityType'] = 'Server')),
        /case.A: uut.entityType violates structural literal/,
      );
      detected(
        scanWith(
          (b) =>
            (((entityNamed(b, 'case.A.linked')['links'] as Json[])[1]!['uut'] as Json)[
              'entityType'
            ] = 'TestAttempt'),
        ),
        /links\[\*\].uut.entityType violates/,
      );
      detected(
        scanWith((b) => ((requestOf(b, 'OC-01')['uut'] as Json)['entityType'] = 'Server')),
        /OC-01: request.uut.entityType violates/,
      );
    });
    it('rejects an added unclassified nested or standalone field, whatever its value', () => {
      detected(
        scanWith((b) => ((entityNamed(b, 'case.A.linked')['links'] as Json[])[0]!['notes'] = 'x')),
        /unclassified path links\[\*\].notes/,
      );
      detected(
        scanWith(
          (b) =>
            ((entityNamed(b, 'case.A.linked')['links'] as Json[])[0]!['parentId'] =
              ENTITY_IDS['uut.A']),
        ),
        /unclassified path links\[\*\].parentId/,
      );
      detected(
        scanWith((b) => (entityNamed(b, 'link.A1')['reportId'] = ENTITY_IDS['uut.A'])),
        /link.A1: unclassified path reportId/,
      );
      detected(
        scanWith((b) => ((entityNamed(b, 'attempt.A1')['uut'] as Json)['label'] = 'x')),
        /unclassified path uut.label/,
      );
      detected(
        scanWith((b) => (entityNamed(b, 'uut.A')['extra'] = { deep: { path: 'x' } })),
        /unclassified path extra.deep.path/,
      );
    });
    it('rejects an invalid timestamp, closed-vocabulary value and version in an entity', () => {
      detected(
        scanWith((b) => (entityNamed(b, 'uut.A')['createdAt'] = '2026-02-30T00:00:00.000Z')),
        /uut.A: createdAt violates timestamp/,
      );
      detected(
        scanWith((b) => (entityNamed(b, 'attempt.A1')['stage'] = 'FCT')),
        /attempt.A1: stage violates/,
      );
      detected(
        scanWith((b) => ((entityNamed(b, 'case.A')['version'] as unknown) = 0)),
        /case.A: version violates integer/,
      );
      detected(
        scanWith((b) => (entityNamed(b, 'link.A1')['role'] = 'ROOT_CAUSE')),
        /link.A1: role violates/,
      );
    });
  });
});
