import assert from 'node:assert/strict';
import { describe as nodeDescribe, it } from 'node:test';
import { compareScenario } from './golden-compare.fixtures';
import type { Mismatch } from './golden-expectation-types.fixtures';
import { GOLDEN_EXPECTATIONS } from './golden-expectations.fixtures';
import type { GoldenExpectation } from './golden-expectation-types.fixtures';
import {
  assertDatabasesGone,
  databases,
  execute,
  judgeRun,
  reportInformational,
  scenarios,
  type Execution,
  type ExecutorDeviation,
  type RunVerdict,
} from './golden-scenarios.integration.test';

/**
 * S0-09 WP-G1, decision D10: negative controls with a DEVIATING EXECUTOR, against the real service on real PostgreSQL.
 *
 * Each control runs one real Golden scenario twice in its own fresh databases: once through the normal executor, which
 * must pass its independently authored expectation, and once through a deliberately deviating wrapper, which must be
 * rejected by the unchanged comparison with EXACTLY the mismatches stated here (or, where stated, at least those). The
 * list of mismatches is written before the run from what the deviation does; it is never copied from the observation.
 * A control that failed for another reason, with an extra or a missing mismatch, fails. Nothing here changes production
 * code, the executor, the expectations or the comparison; the deviations live only in this file and in the optional
 * `deviation` parameter of the shared runner.
 *
 * Registered only when this file is run directly, like the other entries that share the runner.
 */
const isEntryPoint = require.main === module;
const describe = (isEntryPoint ? nodeDescribe : () => undefined) as typeof nodeDescribe;

/**
 * The normal-executor half of a control passes exactly as an ordinary Golden run does (specification 10): mismatches and
 * integrity findings fail it, an informational security-event count is reported and does not.
 */
export const judgeNormalExecutor = (
  expectation: GoldenExpectation,
  normal: Pick<Execution, 'observed' | 'integrity' | 'versionBeforeCall'>,
): RunVerdict => judgeRun(expectation, normal);

type ErrorClass =
  | 'wrong result field'
  | 'wrong version'
  | 'dropped write'
  | 'extra write'
  | 'wrong principal'
  | 'wrong audit column'
  | 'reordered result'
  | 'dropped audit row in the output'
  | 'reordered persisted state';

export interface DeviationControl {
  readonly name: string;
  readonly scenarioId: string;
  readonly errorClass: ErrorClass;
  /** A deviation of the call of the real service (it runs on the real database). */
  readonly deviation?: ExecutorDeviation;
  /** A deviation of what the executor returns (the service and database ran normally). */
  readonly output?: (execution: Execution) => Execution;
  /** `exact`: the comparison reports exactly these `layer path` entries; `includes`: at least these. */
  readonly expected: {
    readonly mode: 'exact' | 'includes';
    readonly mismatches: readonly string[];
  };
}

const successValue = (result: unknown): Record<string, unknown> => {
  const r = result as { ok: boolean; value: Record<string, unknown> };
  assert.equal(r.ok, true, 'the real call succeeded before it was deviated');
  return r.value;
};

const keyOf = (m: Mismatch): string => `${m.layer} ${m.path}`;

const linkPaths = (layer: string, prefix: string): string[] =>
  [0, 1]
    .flatMap((i) => ['attemptId', 'linkedAt', 'role'].map((f) => `${layer} ${prefix}[${i}].${f}`))
    .sort();

export const D10_CONTROLS: readonly DeviationControl[] = [
  {
    name: 'a wrong result field (createdAt)',
    scenarioId: 'RU-01',
    errorClass: 'wrong result field',
    deviation: {
      name: 'rewrites createdAt of the result',
      call: async (real) => {
        const value = successValue(await real());
        return { ok: true, value: { ...value, createdAt: '2000-01-01T00:00:00.000Z' } };
      },
    },
    expected: { mode: 'exact', mismatches: ['L2 $.steps[0].payload.createdAt'] },
  },
  {
    name: 'a wrong version in the result',
    scenarioId: 'LA-01',
    errorClass: 'wrong version',
    deviation: {
      name: 'reports version 3 instead of 2',
      call: async (real) => {
        const value = successValue(await real());
        return { ok: true, value: { ...value, version: 3 } };
      },
    },
    expected: { mode: 'exact', mismatches: ['L2 $.steps[0].payload.version'] },
  },
  {
    name: 'a dropped write hidden by a perfect-looking result',
    scenarioId: 'RU-01',
    errorClass: 'dropped write',
    deviation: {
      name: 'never calls the service and returns the expected payload',
      call: async (_real, tools) => {
        const payload = tools.expectation.steps[0]?.payload;
        assert.ok(payload !== undefined && payload !== null && typeof payload === 'object');
        assert.ok(!('absent' in payload), 'the expectation is a payload, not an absent read');
        return { ok: true, value: payload };
      },
    },
    // L1 and L2 cannot see it (the fake equals the expectation); the missing row, the empty state and the unread
    // script are caught by L3, L4 and the script check.
    expected: {
      mode: 'exact',
      mismatches: [
        'L3 $.steps[0].audit[0]',
        'L4 $.persisted.auditTotal',
        'L4 $.persisted.uutCount',
        'SCRIPT $.script.clock[0]',
        'SCRIPT $.script.ids[0]',
        'SCRIPT $.script.ids[1]',
      ],
    },
  },
  {
    name: 'an extra write behind a correct first result',
    scenarioId: 'RU-01',
    errorClass: 'extra write',
    deviation: {
      name: 'runs the real call twice and returns the first result',
      call: async (real) => {
        const first = await real();
        await real();
        return first;
      },
    },
    expected: {
      mode: 'exact',
      mismatches: [
        'L3 $.steps[0].audit[1]',
        'L4 $.persisted.auditTotal',
        'L4 $.persisted.uutCount',
        'SCRIPT $.script.clock[1]',
        'SCRIPT $.script.ids[2]',
        'SCRIPT $.script.ids[3]',
      ],
    },
  },
  {
    name: 'the wrong principal (a reader instead of the engineer)',
    scenarioId: 'RU-01',
    errorClass: 'wrong principal',
    deviation: {
      name: 'calls with fixture-reader',
      call: async (real, tools) => real(tools.buildContext({ principal: 'fixture-reader' })),
    },
    // the outcome class changes and the committed row is missing; the error details and the state follow
    expected: {
      mode: 'includes',
      mismatches: ['L1 $.steps[0].outcome', 'L3 $.steps[0].audit[0]', 'L4 $.persisted.uutCount'],
    },
  },
  {
    name: 'a wrong correlation id on the committed audit row',
    scenarioId: 'RU-01',
    errorClass: 'wrong audit column',
    deviation: {
      name: 'calls with another valid correlation id',
      call: async (real, tools) =>
        real(tools.buildContext({ correlationId: '0190a5b2-0000-4000-8000-0000000000ff' })),
    },
    // only the persisted audit column differs: the result, the state and the readings are all correct
    expected: { mode: 'exact', mismatches: ['L3 $.steps[0].audit[0].correlationId'] },
  },
  {
    name: 'links returned in the wrong order',
    scenarioId: 'GC-03',
    errorClass: 'reordered result',
    deviation: {
      name: 'reverses the links of the returned case',
      call: async (real) => {
        const value = successValue(await real());
        return {
          ok: true,
          value: { ...value, links: [...(value['links'] as unknown[])].reverse() },
        };
      },
    },
    expected: { mode: 'exact', mismatches: linkPaths('L2', '$.steps[0].payload.links') },
  },
  {
    name: 'the committed audit row missing from the executor output',
    scenarioId: 'RU-01',
    errorClass: 'dropped audit row in the output',
    output: (execution) => ({
      ...execution,
      observed: {
        ...execution.observed,
        steps: execution.observed.steps.map((step) => ({ ...step, audit: [] })),
      },
    }),
    // the database still holds one row, so the persisted audit total agrees; only the delta lost it
    expected: { mode: 'exact', mismatches: ['L3 $.steps[0].audit[0]'] },
  },
  {
    name: 'the persisted links reordered in the executor output',
    scenarioId: 'GC-03',
    errorClass: 'reordered persisted state',
    output: (execution) => ({
      ...execution,
      observed: {
        ...execution.observed,
        persisted: {
          ...execution.observed.persisted,
          links: [...execution.observed.persisted.links].reverse(),
        },
      },
    }),
    expected: { mode: 'exact', mismatches: linkPaths('L4', '$.persisted.links') },
  },
];

describe('S0-09 WP-G1 D10 deviating-executor negative controls (real PostgreSQL)', () => {
  const first = databases.length;

  it('has the controls it claims: unique, on catalogued scenarios, in several distinct error classes', () => {
    assert.equal(new Set(D10_CONTROLS.map((c) => c.name)).size, D10_CONTROLS.length);
    assert.ok(new Set(D10_CONTROLS.map((c) => c.errorClass)).size >= 5);
    for (const control of D10_CONTROLS) {
      assert.ok(
        GOLDEN_EXPECTATIONS.some((e) => e.id === control.scenarioId),
        control.scenarioId,
      );
      assert.ok((control.deviation === undefined) !== (control.output === undefined), control.name);
    }
  });

  for (const control of D10_CONTROLS) {
    it(`${control.scenarioId}: ${control.name} is rejected for exactly the stated reason, and the normal executor passes`, async () => {
      const scenario = scenarios.find((s) => s.id === control.scenarioId);
      const expectation = GOLDEN_EXPECTATIONS.find((e) => e.id === control.scenarioId);
      assert.ok(scenario && expectation, `${control.scenarioId} is a catalogued scenario`);

      // 1. the normal executor passes the same underlying scenario, with no mismatch and no integrity finding
      const normal = await execute(scenario, expectation);
      const normalVerdict = judgeNormalExecutor(expectation, normal);
      reportInformational(`D10 ${control.scenarioId} normal executor`, normalVerdict.informational);
      assert.deepEqual(normalVerdict.failures, [], 'the normal executor passes');

      // 2. the deviating executor ran the real service on a fresh real database
      const deviated = await execute(scenario, expectation, control.deviation);
      const execution = control.output === undefined ? deviated : control.output(deviated);
      const comparison = compareScenario(expectation, execution.observed);
      const found = comparison.mismatches.map(keyOf).sort();
      console.log(
        `D10 ${control.scenarioId} [${control.errorClass}] rejected with ${found.length}: ${found.join('; ')}`,
      );

      // 3. the unchanged comparison rejects it, for the stated reason and no other
      assert.ok(found.length > 0, `${control.name} was not detected`);
      const wanted = [...control.expected.mismatches].sort();
      if (control.expected.mode === 'exact') {
        assert.deepEqual(found, wanted, `${control.name}: rejected for the wrong reason`);
      } else {
        for (const key of wanted)
          assert.ok(found.includes(key), `${control.name}: missing ${key} in ${found.join(', ')}`);
      }
    });
  }

  it('a deviation that changes nothing is not rejected: the controls do not fail by construction', async () => {
    const scenario = scenarios.find((s) => s.id === 'RU-01');
    const expectation = GOLDEN_EXPECTATIONS.find((e) => e.id === 'RU-01');
    assert.ok(scenario && expectation);
    const passthrough = await execute(scenario, expectation, {
      name: 'does nothing',
      call: async (real) => real(),
    });
    assert.deepEqual(compareScenario(expectation, passthrough.observed).mismatches, []);
    assert.deepEqual(passthrough.integrity, []);
  });

  it('every database of the controls is gone', async () => {
    await assertDatabasesGone(databases.slice(first));
    console.log(`D10 databases created and dropped: ${databases.length - first}`);
  });
});
