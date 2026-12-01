import type {
  AbsentMarker,
  AuditRow,
  ExpectedStep,
  GoldenExpectation,
  JsonValue,
  Layer,
  LinkRaceExpectation,
  Mismatch,
  ObservedConsumption,
  ObservedRace,
  ObservedScenario,
  ObservedStep,
  RaceWriterStep,
  PersistedState,
  RaceBranch,
  RaceBranchName,
  RaceComparison,
  ScenarioComparison,
} from './golden-expectation-types.fixtures';

/**
 * S0-09 WP-B: the exact L1 to L4 comparison (specification 9) and the LA-12 winner-branch comparison (11.2). It is
 * database-free. A comparison returns every difference and never throws on one; it never weakens a comparison to
 * accommodate a mismatch. Expected values arrive from golden files and are never derived from actual results.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const present = (record: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined;

const kindOf = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

/**
 * Deep, exact comparison. An object property whose value is `undefined` counts as absent. `null` is a value and is
 * never equal to an absent property. A missing property, an unexpected property, a different type, a different value
 * and a different array length or order are each reported with their path.
 */
export function diffValues(
  expected: unknown,
  actual: unknown,
  path: string,
  layer: Layer,
): Mismatch[] {
  const out: Mismatch[] = [];
  const mismatch = (p: string, e: unknown, a: unknown, message: string): void => {
    out.push({ layer, path: p, expected: e, actual: a, message });
  };
  const walk = (e: unknown, a: unknown, p: string): void => {
    if (kindOf(e) !== kindOf(a)) {
      mismatch(p, e, a, `expected ${kindOf(e)} but observed ${kindOf(a)}`);
      return;
    }
    if (Array.isArray(e) && Array.isArray(a)) {
      const length = Math.max(e.length, a.length);
      for (let i = 0; i < length; i += 1) {
        if (i >= e.length) mismatch(`${p}[${i}]`, undefined, a[i], 'unexpected extra element');
        else if (i >= a.length) mismatch(`${p}[${i}]`, e[i], undefined, 'missing element');
        else walk(e[i], a[i], `${p}[${i}]`);
      }
      return;
    }
    if (isRecord(e) && isRecord(a)) {
      const keys = [...new Set([...Object.keys(e), ...Object.keys(a)])].sort();
      for (const key of keys) {
        const inE = present(e, key);
        const inA = present(a, key);
        if (inE && !inA) mismatch(`${p}.${key}`, e[key], undefined, 'missing property');
        else if (!inE && inA) mismatch(`${p}.${key}`, undefined, a[key], 'unexpected property');
        else if (inE && inA) walk(e[key], a[key], `${p}.${key}`);
      }
      return;
    }
    if (e !== a) mismatch(p, e, a, 'value differs');
  };
  walk(expected, actual, path);
  return out;
}

// ---- layers -------------------------------------------------------------------------------------------------------------

const outcomeText = (outcome: ExpectedStep['outcome']): string =>
  outcome === 'success' ? 'success' : outcome.error;

/** L1: outcome class and exact error code. */
export function compareL1(
  expected: RaceWriterStep,
  observed: RaceWriterStep,
  path: string,
): Mismatch[] {
  const e = outcomeText(expected.outcome);
  const a = outcomeText(observed.outcome);
  return e === a
    ? []
    : [
        {
          layer: 'L1',
          path: `${path}.outcome`,
          expected: e,
          actual: a,
          message: 'outcome differs',
        },
      ];
}

/** L2: the normalized payload (projected result or error details). `undefined` means no payload and is exact. */
export function compareL2(
  expected: RaceWriterStep,
  observed: RaceWriterStep,
  path: string,
): Mismatch[] {
  const e: JsonValue | AbsentMarker | undefined = expected.payload;
  const a: JsonValue | AbsentMarker | undefined = observed.payload;
  if (e === undefined && a === undefined) return [];
  if (e === undefined || a === undefined) {
    return [
      {
        layer: 'L2',
        path: `${path}.payload`,
        expected: e,
        actual: a,
        message: e === undefined ? 'unexpected payload' : 'missing payload',
      },
    ];
  }
  return diffValues(e, a, `${path}.payload`, 'L2');
}

/**
 * L3: the complete Audit Delta. Every committed column of every row is compared (a row has exactly the 14 columns
 * of specification 5.1), the rows are compared in order, and a missing, an extra or a reordered row is a mismatch.
 */
export function compareL3(
  expected: readonly AuditRow[],
  observed: readonly AuditRow[],
  path: string,
): Mismatch[] {
  return diffValues(expected, observed, path, 'L3');
}

/** L4: final persisted state: counts, case versions, links (in rule order) and the audit total. */
export function compareL4(
  expected: PersistedState,
  observed: PersistedState,
  path: string,
): Mismatch[] {
  return diffValues(expected, observed, path, 'L4');
}

/** The scripted readings: the run must consume exactly the scripted ids and clock readings, no more, no fewer. */
export function compareScript(
  expected: { readonly ids: readonly string[]; readonly clock: readonly string[] },
  observed: ObservedConsumption,
  path: string,
): Mismatch[] {
  return [
    ...diffValues(expected.ids, observed.ids, `${path}.ids`, 'SCRIPT'),
    ...diffValues(expected.clock, observed.clock, `${path}.clock`, 'SCRIPT'),
  ];
}

/** One step: L1, L2 and L3. */
export function compareStep(
  expected: ExpectedStep,
  observed: ObservedStep,
  path: string,
): Mismatch[] {
  return [
    ...compareL1(expected, observed, path),
    ...compareL2(expected, observed, path),
    ...compareL3(expected.audit, observed.audit, `${path}.audit`),
  ];
}

/** An ordinary scenario: script, every step, then the final persisted state. */
export function compareScenario(
  expected: GoldenExpectation,
  observed: ObservedScenario,
): ScenarioComparison {
  const mismatches: Mismatch[] = [
    ...compareScript(expected.script, observed.consumption, '$.script'),
  ];
  const informational: Mismatch[] = [];
  if (expected.steps.length !== observed.steps.length) {
    mismatches.push({
      layer: 'L1',
      path: '$.steps',
      expected: expected.steps.length,
      actual: observed.steps.length,
      message: 'the number of steps differs',
    });
  }
  expected.steps.forEach((step, index) => {
    const seen = observed.steps[index];
    if (seen === undefined) return;
    mismatches.push(...compareStep(step, seen, `$.steps[${index}]`));
    if (step.securityEvents !== undefined && step.securityEvents !== seen.securityEvents) {
      informational.push({
        layer: 'L1',
        path: `$.steps[${index}].securityEvents`,
        expected: step.securityEvents,
        actual: seen.securityEvents,
        message: 'security-event count differs (informational)',
      });
    }
  });
  mismatches.push(...compareL4(expected.persisted, observed.persisted, '$.persisted'));
  return { mismatches, informational };
}

// ---- LA-12 -------------------------------------------------------------------------------------------------------------

const conflict = 'investigation.concurrency_conflict';

/**
 * The winner, from the observed outcomes only: exactly one writer succeeded and the other answered the repository
 * concurrency conflict. Anything else (two successes, two conflicts, an unexpected error) has no winner.
 */
export function identifyWinner(
  writerA: RaceWriterStep,
  writerB: RaceWriterStep,
): { readonly winner: RaceBranchName | undefined; readonly reason: string } {
  const a = outcomeText(writerA.outcome);
  const b = outcomeText(writerB.outcome);
  if (a === 'success' && b === conflict) return { winner: 'A', reason: 'writer A succeeded' };
  if (b === 'success' && a === conflict) return { winner: 'B', reason: 'writer B succeeded' };
  return {
    winner: undefined,
    reason: `no single winner: writer A answered ${a} and writer B answered ${b}`,
  };
}

/** One complete branch: both writers (L1, L2), the whole Audit Delta (L3) and the final state (L4). */
export function compareBranch(
  branch: RaceBranch,
  observed: ObservedRace,
  path: string,
): Mismatch[] {
  return [
    ...compareL1(branch.writerA, observed.writerA, `${path}.writerA`),
    ...compareL2(branch.writerA, observed.writerA, `${path}.writerA`),
    ...compareL1(branch.writerB, observed.writerB, `${path}.writerB`),
    ...compareL2(branch.writerB, observed.writerB, `${path}.writerB`),
    ...compareL3(branch.audit, observed.audit, `${path}.audit`),
    ...compareL4(branch.persisted, observed.persisted, `${path}.persisted`),
  ];
}

/**
 * LA-12 (specification 11.2): identify the winner, select the pre-authored branch for it, compare that complete
 * branch exactly, and reject everything else. Only the outcomes choose the branch, never the audit or the state, so a
 * result that mixes fields of both branches matches neither and fails. Per-writer scripted readings are checked too.
 */
export function compareRace(expected: LinkRaceExpectation, observed: ObservedRace): RaceComparison {
  const mismatches: Mismatch[] = [
    ...compareScript(expected.writers[0], observed.consumption[0], '$.writers[0]'),
    ...compareScript(expected.writers[1], observed.consumption[1], '$.writers[1]'),
  ];
  const { winner, reason } = identifyWinner(observed.writerA, observed.writerB);
  if (winner === undefined) {
    mismatches.push({
      layer: 'RACE',
      path: '$',
      expected: 'one success and one conflict',
      actual: reason,
      message: reason,
    });
    return { branch: undefined, mismatches };
  }
  mismatches.push(...compareBranch(expected.branches[winner], observed, `$.branch${winner}`));
  return { branch: winner, mismatches };
}

// ---- drift -------------------------------------------------------------------------------------------------------------

/** The part of an S0-08 scenario a catalogue is checked against. Structural: no `@sdris/testing` import here. */
export interface DeclaredScenario {
  readonly id: string;
  readonly outcome:
    { readonly kind: 'success' } | { readonly kind: 'error'; readonly code: string };
  readonly audit: readonly string[];
}

/**
 * Drift between a catalogue of expectations and the declared scenarios: the ids must be exactly the declared ids, and
 * the first step's outcome class and the committed audit categories of each expectation must equal the declaration.
 * `LA-12` is a race; its declared outcome is checked by its branches elsewhere, so only presence is checked here.
 */
export function catalogueDrift(
  expectations: readonly { readonly id: string; readonly steps?: readonly ExpectedStep[] }[],
  scenarios: readonly DeclaredScenario[],
): string[] {
  const errors: string[] = [];
  const declared = new Map(scenarios.map((s) => [s.id, s]));
  const seen = new Set<string>();
  for (const e of expectations) {
    if (seen.has(e.id)) errors.push(`${e.id}: duplicate expectation`);
    seen.add(e.id);
    const s = declared.get(e.id);
    if (s === undefined) {
      errors.push(`${e.id}: no such S0-08 scenario`);
      continue;
    }
    if (e.steps === undefined || e.steps.length === 0) continue;
    const last = e.steps[e.steps.length - 1]!;
    const wanted = s.outcome.kind === 'success' ? 'success' : s.outcome.code;
    if (outcomeText(last.outcome) !== wanted) {
      errors.push(`${e.id}: outcome ${outcomeText(last.outcome)} but S0-08 declares ${wanted}`);
    }
    const categories = last.audit.map((row) => row.action.replace(/^investigation\./, ''));
    if (JSON.stringify(categories) !== JSON.stringify(s.audit)) {
      errors.push(
        `${e.id}: audit [${categories.join(', ')}] but S0-08 declares [${s.audit.join(', ')}]`,
      );
    }
  }
  for (const id of declared.keys()) if (!seen.has(id)) errors.push(`${id}: no expectation`);
  return errors;
}
