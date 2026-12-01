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
  readonly operation: string;
  /** The S0-08 `givenEntities`: the symbolic references of the entities the scenario starts from. */
  readonly givenEntities: readonly string[];
  readonly outcome:
    { readonly kind: 'success' } | { readonly kind: 'error'; readonly code: string };
  readonly audit: readonly string[];
  /** `id_collision`, `version_at_maximum` or `concurrent_race` when the scenario has a special prerequisite. */
  readonly requires?: string | undefined;
}

/** What a catalogue entry may carry: `steps` (an ordinary scenario) or `branches` (the LA-12 race), never both. */
export interface CatalogueEntry {
  readonly id: string;
  readonly steps?: readonly ExpectedStep[];
  readonly branches?: { readonly A: RaceBranch; readonly B: RaceBranch };
}

const categoryOf = (action: string): string => action.replace(/^investigation\./, '');
const categories = (rows: readonly { readonly action: string }[]): string =>
  `[${rows.map((r) => categoryOf(r.action)).join(', ')}]`;
const declaredCategories = (audit: readonly string[]): string => `[${audit.join(', ')}]`;
const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, index) => item === b[index]);
const conflictCode = 'investigation.concurrency_conflict';

/**
 * The audit category each operation commits on success, taken from the S0-08 declarations themselves: the scenarios
 * that succeed and declare exactly one committed row. An operation with no such scenario, or with two different
 * categories, is not guessed: it is reported as drift by whoever needs it.
 */
function committedCategoryByOperation(
  scenarios: readonly DeclaredScenario[],
): Map<string, string | undefined> {
  const found = new Map<string, Set<string>>();
  for (const s of scenarios) {
    if (s.outcome.kind !== 'success' || s.audit.length !== 1) continue;
    const set = found.get(s.operation) ?? new Set<string>();
    set.add(s.audit[0]!);
    found.set(s.operation, set);
  }
  const out = new Map<string, string | undefined>();
  for (const [operation, set] of found)
    out.set(operation, set.size === 1 ? [...set][0] : undefined);
  return out;
}

/**
 * Drift between a catalogue and the S0-08 scenarios (specification 5 and 10). Nothing is skipped silently:
 *
 * - the ids must be exactly the declared ids (a missing, an extra and a duplicate id each fail);
 * - an ordinary scenario must carry `steps` (a non-empty array) and no `branches`: one step, or two when the
 *   scenario `requires` an `id_collision` (its own first call, then the colliding call);
 * - the last step is the call the declaration describes: its outcome class and its committed audit categories must
 *   equal the S0-08 `outcome` and `audit` (for the collision scenarios the colliding call writes none);
 * - the first step of a collision scenario must succeed and commit exactly the row its operation commits;
 * - the LA-12 race (`requires: concurrent_race`) carries exactly the two branches `A` and `B` and no `steps`; in
 *   each branch exactly one writer succeeds and the other answers the declared repository conflict, and the whole
 *   Audit Delta has the declared audit categories. The branch contents themselves are compared by `compareRace`.
 */
export function catalogueDrift(
  expectations: readonly CatalogueEntry[],
  scenarios: readonly DeclaredScenario[],
): string[] {
  const errors: string[] = [];
  const declared = new Map(scenarios.map((s) => [s.id, s]));
  const committed = committedCategoryByOperation(scenarios);
  const seen = new Set<string>();
  for (const e of expectations) {
    if (seen.has(e.id)) errors.push(`${e.id}: duplicate expectation`);
    seen.add(e.id);
    const s = declared.get(e.id);
    if (s === undefined) {
      errors.push(`${e.id}: no such S0-08 scenario`);
      continue;
    }
    if (s.requires === 'concurrent_race') raceDrift(e, s, errors);
    else ordinaryDrift(e, s, committed, errors);
  }
  for (const id of declared.keys()) if (!seen.has(id)) errors.push(`${id}: no expectation`);
  return errors;
}

function ordinaryDrift(
  e: CatalogueEntry,
  s: DeclaredScenario,
  committed: ReadonlyMap<string, string | undefined>,
  errors: string[],
): void {
  if (e.branches !== undefined) errors.push(`${e.id}: an ordinary scenario must not have branches`);
  const steps: unknown = e.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    errors.push(`${e.id}: an ordinary scenario needs a non-empty steps array`);
    return;
  }
  const list = steps as readonly ExpectedStep[];
  const wantedSteps = s.requires === 'id_collision' ? 2 : 1;
  if (list.length !== wantedSteps) {
    errors.push(`${e.id}: ${list.length} step(s) but S0-08 requires ${wantedSteps}`);
  }
  const last = list[list.length - 1]!;
  const wanted = s.outcome.kind === 'success' ? 'success' : s.outcome.code;
  if (outcomeText(last.outcome) !== wanted) {
    errors.push(`${e.id}: outcome ${outcomeText(last.outcome)} but S0-08 declares ${wanted}`);
  }
  if (
    !sameList(
      last.audit.map((r) => categoryOf(r.action)),
      s.audit,
    )
  ) {
    errors.push(
      `${e.id}: audit ${categories(last.audit)} but S0-08 declares ${declaredCategories(s.audit)}`,
    );
  }
  if (s.requires === 'id_collision' && list.length >= 2) {
    const first = list[0]!;
    if (outcomeText(first.outcome) !== 'success') {
      errors.push(`${e.id}: the first call must succeed, but it is ${outcomeText(first.outcome)}`);
    }
    const category = committed.get(s.operation);
    if (category === undefined) {
      errors.push(`${e.id}: S0-08 does not determine the audit category of ${s.operation}`);
    } else if (
      !sameList(
        first.audit.map((r) => categoryOf(r.action)),
        [category],
      )
    ) {
      errors.push(
        `${e.id}: the first call audit ${categories(first.audit)} but it must commit [${category}]`,
      );
    }
  }
}

function raceDrift(e: CatalogueEntry, s: DeclaredScenario, errors: string[]): void {
  if (e.steps !== undefined)
    errors.push(`${e.id}: a race scenario is governed by its branches, not by steps`);
  const branches: unknown = e.branches;
  if (branches === undefined || branches === null || typeof branches !== 'object') {
    errors.push(`${e.id}: a race scenario needs the two branches A and B`);
    return;
  }
  const keys = Object.keys(branches).sort();
  if (!sameList(keys, ['A', 'B'])) {
    errors.push(`${e.id}: the branches must be exactly A and B, found [${keys.join(', ')}]`);
    return;
  }
  const declaredCode = s.outcome.kind === 'error' ? s.outcome.code : undefined;
  if (declaredCode !== conflictCode) {
    errors.push(
      `${e.id}: S0-08 declares ${declaredCode ?? 'success'} but a race must declare ${conflictCode}`,
    );
  }
  const typed = branches as { readonly A: RaceBranch; readonly B: RaceBranch };
  for (const name of ['A', 'B'] as const) {
    const branch = typed[name];
    const winner = name === 'A' ? branch.writerA : branch.writerB;
    const loser = name === 'A' ? branch.writerB : branch.writerA;
    if (outcomeText(winner.outcome) !== 'success') {
      errors.push(
        `${e.id}: branch ${name}: writer ${name} must succeed, but it is ${outcomeText(winner.outcome)}`,
      );
    }
    if (outcomeText(loser.outcome) !== (declaredCode ?? conflictCode)) {
      errors.push(
        `${e.id}: branch ${name}: the other writer must answer ${declaredCode ?? conflictCode}, but it is ${outcomeText(loser.outcome)}`,
      );
    }
    if (
      !sameList(
        branch.audit.map((r) => categoryOf(r.action)),
        s.audit,
      )
    ) {
      errors.push(
        `${e.id}: branch ${name}: audit ${categories(branch.audit)} but S0-08 declares ${declaredCategories(s.audit)}`,
      );
    }
  }
}

/**
 * The special setup markers a golden file may author besides S0-08 entity references, each tied to the S0-08
 * `requires` prerequisite that authorizes it. `case_version_max` is the test-only SQL step of LA-11
 * (`version_at_maximum`). A marker is not an entity reference and is never seeded as one; any other name that is not
 * a declared entity reference is an unauthorized addition.
 */
export const AUTHORIZED_SETUP_MARKERS: Readonly<Record<string, string>> = Object.freeze({
  case_version_max: 'version_at_maximum',
});

export interface SetupEntry {
  readonly id: string;
  readonly setup: readonly string[];
}

/**
 * Drift between each authored `setup` and the S0-08 `givenEntities` (specification 5). The authored list is what the
 * scenario asks for; the foreign-key parents that the seeding helper adds (the UUT of an attempt, the attempts of a
 * linked case) are closure performed by the helper and are neither authored here nor required here. Reported: a
 * missing reference, an extra reference (including a misspelled one), a duplicate, an authorized marker on a scenario
 * that does not `require` it, and a required marker that is missing. An id with no S0-08 scenario is left to
 * `catalogueDrift`.
 */
export function setupDrift(
  entries: readonly SetupEntry[],
  scenarios: readonly DeclaredScenario[],
): string[] {
  const errors: string[] = [];
  const declared = new Map(scenarios.map((s) => [s.id, s]));
  for (const entry of entries) {
    const s = declared.get(entry.id);
    if (s === undefined) continue;
    const setup: unknown = entry.setup;
    if (!Array.isArray(setup) || setup.some((item) => typeof item !== 'string')) {
      errors.push(`${entry.id}: setup must be an array of text references`);
      continue;
    }
    const list = setup as readonly string[];
    const counts = new Map<string, number>();
    for (const item of list) counts.set(item, (counts.get(item) ?? 0) + 1);
    for (const [item, n] of counts) {
      if (n > 1) errors.push(`${entry.id}: duplicate setup reference ${item}`);
    }
    const isMarker = (item: string): boolean => Object.hasOwn(AUTHORIZED_SETUP_MARKERS, item);
    const references = [...counts.keys()].filter((item) => !isMarker(item));
    const given = new Set(s.givenEntities);
    for (const reference of given) {
      if (!references.includes(reference))
        errors.push(`${entry.id}: missing setup reference ${reference}`);
    }
    for (const reference of references) {
      if (!given.has(reference)) {
        errors.push(`${entry.id}: setup reference ${reference} is not in the S0-08 givenEntities`);
      }
    }
    for (const marker of [...counts.keys()].filter(isMarker)) {
      if (AUTHORIZED_SETUP_MARKERS[marker] !== s.requires) {
        errors.push(`${entry.id}: unauthorized setup marker ${marker}`);
      }
    }
    for (const [marker, requires] of Object.entries(AUTHORIZED_SETUP_MARKERS)) {
      if (s.requires === requires && !counts.has(marker)) {
        errors.push(`${entry.id}: missing required setup marker ${marker}`);
      }
    }
  }
  return errors;
}
