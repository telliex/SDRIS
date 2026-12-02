import assert from 'node:assert/strict';
import { describe as nodeDescribe, it } from 'node:test';
import { diffValues } from './golden-compare.fixtures';
import type { GoldenExpectation } from './golden-expectation-types.fixtures';
import { GOLDEN_EXPECTATIONS } from './golden-expectations.fixtures';
import { normalizeValue } from './golden-projection.fixtures';
import {
  assertDatabasesGone,
  databases,
  execute,
  executeRace,
  judgeRun,
  raceProblems,
  reportInformational,
  scenarios,
  type DatabaseRecord,
  type Execution,
  type RunVerdict,
} from './golden-scenarios.integration.test';

/**
 * S0-09 WP-F2: deterministic Replay and recorded, seeded Shuffle of the 46 Golden scenarios (decision G4).
 *
 * Three complete passes, every scenario in its own fresh migrated PostgreSQL database every time:
 *   1. the original pass, in catalogue order;
 *   2. the replay pass, in the same order;
 *   3. the shuffled pass, in a permutation of a recorded numeric seed.
 *
 * The 45 non-race scenarios must satisfy their independently authored Golden Expectation in every pass (exact L1 to
 * L4, the full audit delta, the scripted ids and clock, integrity) AND be byte-equal, by scenario id, across the passes.
 * LA-12 is a real PostgreSQL race in every pass and must satisfy exactly one complete winner branch each time; two runs
 * won by different writers are equivalent and are never compared for equality.
 *
 * The scenario runner is the one in `golden-scenarios.integration.test.ts`, imported without registering or running any
 * of its tests; nothing of it is duplicated here. This file registers its tests only when it is run directly.
 */
const isEntryPoint = require.main === module;
const describe = (isEntryPoint ? nodeDescribe : () => undefined) as typeof nodeDescribe;

// ---- pure parts (exported for the database-free spec) -----------------------------------------------------------------------

/** Recorded in the report. Override with `SDRIS_GOLDEN_SHUFFLE_SEED` to reproduce another order. */
export const DEFAULT_SHUFFLE_SEED = 20261201;

/** A small, well-known 32-bit generator (mulberry32): the same seed always gives the same sequence. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function assertSeed(seed: number): number {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError('the shuffle seed must be an integer from 0 to 4294967295');
  }
  return seed;
}

/** A Fisher-Yates shuffle driven by the seed. Returns a new array and never touches the input. */
export function seededOrder<T>(items: readonly T[], seed: number): T[] {
  const next = mulberry32(assertSeed(seed));
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** One scenario's result in one pass: byte-comparable text for an ordinary scenario, a verdict for the race. */
export type PassResult =
  | { readonly kind: 'ordinary'; readonly canonical: string }
  | {
      readonly kind: 'race';
      readonly winner: 'A' | 'B' | null;
      readonly problems: readonly string[];
    };

/** Canonical text of a normalized observation: sorted keys, `null` kept, absent properties dropped, order kept. */
export const canonicalize = (value: unknown): string => JSON.stringify(normalizeValue(value));

/** Where two canonical results first differ, as a path with both values; never silently equal. */
export function firstDifference(left: string, right: string): string {
  const found = diffValues(JSON.parse(left), JSON.parse(right), '$', 'L2')[0];
  return found === undefined
    ? 'the texts differ but the values do not (key order)'
    : `${found.path}: ${found.message}; first pass ${JSON.stringify(found.expected)}, this pass ${JSON.stringify(found.actual)}`;
}

/**
 * The differences between a pass and the original, by scenario id (never by position): a missing or an extra id; for an
 * ordinary scenario any byte difference; for the race only that this pass satisfied a complete branch. The winners of the
 * race are allowed to differ.
 */
export function comparePasses(
  label: string,
  original: ReadonlyMap<string, PassResult>,
  other: ReadonlyMap<string, PassResult>,
  expectedIds: readonly string[],
): string[] {
  const differences: string[] = [];
  for (const id of expectedIds) {
    if (!original.has(id)) differences.push(`${label} ${id}: missing from the original pass`);
    if (!other.has(id)) differences.push(`${label} ${id}: missing from this pass`);
  }
  for (const id of other.keys()) {
    if (!expectedIds.includes(id)) differences.push(`${label} ${id}: an extra scenario`);
  }
  for (const id of expectedIds) {
    const a = original.get(id);
    const b = other.get(id);
    if (a === undefined || b === undefined) continue;
    if (a.kind !== b.kind) {
      differences.push(`${label} ${id}: the kind of result differs`);
    } else if (a.kind === 'ordinary' && b.kind === 'ordinary') {
      if (a.canonical !== b.canonical) {
        differences.push(
          `${label} ${id}: not byte-equal to the original; ${firstDifference(a.canonical, b.canonical)}`,
        );
      }
    } else if (a.kind === 'race' && b.kind === 'race') {
      for (const [name, result] of [
        ['original', a],
        [label, b],
      ] as const) {
        if (result.winner === null || result.problems.length > 0) {
          differences.push(
            `${label} ${id}: the ${name} race matched no complete branch: ${result.problems.join('; ')}`,
          );
        }
      }
    }
  }
  return differences;
}

/**
 * The acceptance decision for one ordinary scenario in one pass: the shared Golden decision (`judgeRun`), plus exactly one
 * database created for it and dropped. Informational observations are returned to be reported, never as failures.
 */
export function judgePassRun(
  expectation: GoldenExpectation,
  run: Pick<Execution, 'observed' | 'integrity' | 'versionBeforeCall'>,
  created: readonly Pick<DatabaseRecord, 'name' | 'dropped' | 'dropError'>[],
): RunVerdict {
  const verdict = judgeRun(expectation, run);
  const failures = [...verdict.failures];
  if (created.length !== 1 || created.some((d) => !d.dropped)) {
    failures.push(
      `cleanup: ${created.map((d) => `${d.name} dropped=${d.dropped} ${d.dropError ?? ''}`).join(', ')}`,
    );
  }
  return { failures, informational: verdict.informational };
}

// ---- the passes (real PostgreSQL) ---------------------------------------------------------------------------------------------

interface PassSummary {
  readonly label: string;
  readonly order: readonly string[];
  readonly results: Map<string, PassResult>;
  readonly durationMs: number;
  readonly databasesCreated: number;
  readonly raceWinner: 'A' | 'B' | null;
}

const RACE_ID = 'LA-12';
const CATALOGUE_IDS: readonly string[] = [...GOLDEN_EXPECTATIONS.map((e) => e.id), RACE_ID];

/** The first failure, with everything needed to act on it: scenario, layer, values, script consumption, cleanup. */
function failure(label: string, id: string, problems: readonly string[], extra: string): Error {
  return new Error(
    `${label} ${id}: first failure: ${problems[0]} (all: ${problems.join(' | ')}); ${extra}`,
  );
}

async function runPass(label: string, order: readonly string[]): Promise<PassSummary> {
  const started = Date.now();
  const firstDatabase = databases.length;
  const results = new Map<string, PassResult>();
  let raceWinner: 'A' | 'B' | null = null;
  for (const id of order) {
    const before = databases.length;
    if (id === RACE_ID) {
      const record = await executeRace(`${label}:${id}`);
      const problems = raceProblems(record);
      const cleanup = databases
        .slice(before)
        .map((d) => `${d.name} dropped=${d.dropped}`)
        .join(', ');
      if (problems.length > 0) {
        throw failure(
          label,
          id,
          problems,
          `consumption ${JSON.stringify(record.consumption)}; cleanup ${cleanup}`,
        );
      }
      raceWinner = record.winner;
      results.set(id, { kind: 'race', winner: record.winner, problems });
      continue;
    }
    const scenario = scenarios.find((s) => s.id === id);
    const expectation = GOLDEN_EXPECTATIONS.find((e) => e.id === id);
    assert.ok(scenario && expectation, `${id} is a catalogued S0-08 scenario`);
    const run = await execute(scenario, expectation);
    const verdict = judgePassRun(expectation, run, databases.slice(before));
    reportInformational(`${label} ${id}`, verdict.informational);
    if (verdict.failures.length > 0) {
      throw failure(
        label,
        id,
        verdict.failures,
        `consumption ${JSON.stringify(run.observed.consumption)}`,
      );
    }
    results.set(id, {
      kind: 'ordinary',
      canonical: canonicalize({
        observed: run.observed,
        integrity: run.integrity,
        versionBeforeCall: run.versionBeforeCall ?? null,
      }),
    });
  }
  return {
    label,
    order,
    results,
    durationMs: Date.now() - started,
    databasesCreated: databases.length - firstDatabase,
    raceWinner,
  };
}

describe('S0-09 WP-F2 replay and seeded shuffle (real PostgreSQL, one database per scenario per pass)', () => {
  const seed = assertSeed(Number(process.env['SDRIS_GOLDEN_SHUFFLE_SEED'] ?? DEFAULT_SHUFFLE_SEED));
  const passes: PassSummary[] = [];
  const first = databases.length;

  it('the catalogue is the 46 S0-08 scenarios, exactly', () => {
    assert.equal(CATALOGUE_IDS.length, 46);
    assert.deepEqual([...CATALOGUE_IDS].sort(), scenarios.map((s) => s.id).sort());
  });

  it(
    'original pass: every scenario satisfies its Golden Expectation, in catalogue order',
    { timeout: 120_000 },
    async () => {
      const pass = await runPass('original', CATALOGUE_IDS);
      passes.push(pass);
      assert.equal(pass.results.size, 46);
      assert.equal(pass.databasesCreated, 46);
    },
  );

  it(
    'replay pass: the same order again, byte-equal for the 45 ordinary scenarios, a complete branch for LA-12',
    { timeout: 120_000 },
    async () => {
      const original = passes[0];
      assert.ok(original, 'the original pass ran');
      const pass = await runPass('replay', CATALOGUE_IDS);
      passes.push(pass);
      assert.equal(pass.databasesCreated, 46);
      assert.deepEqual(comparePasses('replay', original.results, pass.results, CATALOGUE_IDS), []);
    },
  );

  it(
    'shuffled pass: a recorded seeded permutation, compared with the original by scenario id',
    { timeout: 120_000 },
    async () => {
      const original = passes[0];
      assert.ok(original, 'the original pass ran');
      const order = seededOrder(CATALOGUE_IDS, seed);
      assert.deepEqual(
        [...order].sort(),
        [...CATALOGUE_IDS].sort(),
        'a permutation of the catalogue',
      );
      assert.deepEqual(
        order,
        seededOrder(CATALOGUE_IDS, seed),
        'the seed reproduces the same order',
      );
      console.log(`shuffle seed ${seed}; order: ${order.join(' ')}`);
      const pass = await runPass('shuffle', order);
      passes.push(pass);
      assert.equal(pass.databasesCreated, 46);
      assert.deepEqual(comparePasses('shuffle', original.results, pass.results, CATALOGUE_IDS), []);
    },
  );

  it('every database of the three passes is gone, and the cost is reported', async () => {
    assert.equal(passes.length, 3, 'all three passes ran');
    await assertDatabasesGone(databases.slice(first));
    const ordinary = passes.map((p) => p.durationMs);
    console.log(
      `golden replay cost: ${passes.map((p) => `${p.label} ${p.durationMs} ms (${p.databasesCreated} databases, LA-12 winner ${p.raceWinner ?? 'none'})`).join('; ')}; ` +
        `databases created and dropped in total ${databases.length - first}; passes sum ${ordinary.reduce((a, b) => a + b, 0)} ms`,
    );
  });
});
