import type { DatabaseConnection } from '@sdris/database';
import type {
  CaseTestAttemptLinkDto,
  InvestigationCaseDto,
  TestAttemptDto,
  UutDto,
} from '@sdris/contracts';

/**
 * S0-09 WP-A: test-only SQL seeding of the exact S0-08 entity states in a disposable, already migrated database
 * (specification 4, decision D3). It receives an existing database handle and never creates a database (G2). The
 * rows are written without the service, so no audit row is written and no id or clock reading is consumed. Nothing
 * here is a production seed: it is imported only by golden test files and is excluded from the production build.
 */

/**
 * The S0-08 entity fixtures this helper seeds from. The entry test file passes `buildEntityFixtures()`: a
 * `*.fixtures.ts` helper cannot import `@sdris/testing` (the architecture checker allows only recognised test
 * files to), so the data arrives as a parameter and nothing is re-declared here.
 */
export interface SeedFixtures {
  readonly 'uut.A': UutDto;
  readonly 'uut.B': UutDto;
  readonly 'uut.C': UutDto;
  readonly 'attempt.A1': TestAttemptDto;
  readonly 'attempt.A2': TestAttemptDto;
  readonly 'attempt.B1': TestAttemptDto;
  readonly 'case.A': InvestigationCaseDto;
  readonly 'case.A.after_A1': InvestigationCaseDto;
  readonly 'case.A.linked': InvestigationCaseDto;
  readonly 'link.A1': CaseTestAttemptLinkDto;
  readonly 'link.A2': CaseTestAttemptLinkDto;
}

/** A symbolic S0-08 entity reference (`uut.A`, `case.A.linked`, `missing.uut`, ...). */
export type SeedRef = string;

/** The seeded rows, after closing the given references over their foreign-key parents. */
interface SeedPlan {
  readonly uuts: readonly ('uut.A' | 'uut.B' | 'uut.C')[];
  readonly attempts: readonly ('attempt.A1' | 'attempt.A2' | 'attempt.B1')[];
  readonly caseState: 'case.A' | 'case.A.after_A1' | 'case.A.linked' | undefined;
}

const UUT_OF_ATTEMPT = {
  'attempt.A1': 'uut.A',
  'attempt.A2': 'uut.A',
  'attempt.B1': 'uut.B',
} as const;

const ATTEMPTS_OF_CASE = {
  'case.A': [],
  'case.A.after_A1': ['attempt.A1'],
  'case.A.linked': ['attempt.A1', 'attempt.A2'],
} as const;

/** Closes the references over their parents. Combinations the fixtures cannot express are refused, not guessed. */
export function planSeed(refs: readonly SeedRef[]): SeedPlan {
  const uuts = new Set<'uut.A' | 'uut.B' | 'uut.C'>();
  const attempts = new Set<'attempt.A1' | 'attempt.A2' | 'attempt.B1'>();
  const cases = new Set<'case.A' | 'case.A.after_A1' | 'case.A.linked'>();
  for (const ref of refs) {
    if (ref.startsWith('missing.')) continue; // a `missing.*` reference names an entity that must not exist
    if (ref === 'uut.A' || ref === 'uut.B' || ref === 'uut.C') uuts.add(ref);
    else if (ref === 'attempt.A1' || ref === 'attempt.A2' || ref === 'attempt.B1') {
      attempts.add(ref);
      uuts.add(UUT_OF_ATTEMPT[ref]);
    } else if (ref === 'case.A' || ref === 'case.A.after_A1' || ref === 'case.A.linked') {
      cases.add(ref);
      uuts.add('uut.A');
    } else {
      throw new RangeError(`the entity reference ${ref} cannot be seeded on its own`);
    }
  }
  if (cases.size > 1) {
    throw new RangeError('one case id has one state at a time: seed only one of the case.A states');
  }
  const caseState = [...cases][0];
  if (caseState !== undefined) {
    for (const attempt of ATTEMPTS_OF_CASE[caseState]) {
      attempts.add(attempt);
      uuts.add(UUT_OF_ATTEMPT[attempt]);
    }
  }
  return { uuts: [...uuts].sort(), attempts: [...attempts].sort(), caseState };
}

/** Inserts the planned rows in foreign-key order: UUTs, attempts, the case, then its links. */
export async function seedEntities(
  database: DatabaseConnection,
  refs: readonly SeedRef[],
  fixtures: SeedFixtures,
): Promise<void> {
  const plan = planSeed(refs);
  const query = (text: string, values: unknown[]) => database.pool.query(text, values);
  for (const ref of plan.uuts) {
    const uut = fixtures[ref];
    await query(
      'insert into investigation.uut (id, serial_number, hostname, created_at) values ($1, $2, $3, $4)',
      [uut.id, uut.serialNumber ?? null, uut.hostname ?? null, uut.createdAt],
    );
  }
  for (const ref of plan.attempts) {
    const attempt = fixtures[ref];
    await query(
      'insert into investigation.test_attempt (id, uut_id, stage, external_execution_reference, registered_at) values ($1, $2, $3, $4, $5)',
      [
        attempt.id,
        attempt.uut.id,
        attempt.stage,
        attempt.externalExecutionReference ?? null,
        attempt.registeredAt,
      ],
    );
  }
  if (plan.caseState !== undefined) {
    const investigationCase = fixtures[plan.caseState];
    await query(
      'insert into investigation.investigation_case (id, uut_id, opened_at, version) values ($1, $2, $3, $4)',
      [
        investigationCase.id,
        investigationCase.uut.id,
        investigationCase.openedAt,
        investigationCase.version,
      ],
    );
    for (const link of investigationCase.links) {
      await query(
        'insert into investigation.case_test_attempt_link (case_id, attempt_id, uut_id, role, linked_at) values ($1, $2, $3, $4, $5)',
        [link.caseId, link.attemptId, link.uut.id, link.role, link.linkedAt],
      );
    }
  }
}

/** Test-only SQL for the version-exhaustion setup (LA-11): the case row is the only row changed. */
export async function setCaseVersion(
  database: DatabaseConnection,
  caseId: string,
  version: number,
): Promise<void> {
  const result = await database.pool.query(
    'update investigation.investigation_case set version = $2 where id = $1',
    [caseId, version],
  );
  if (result.rowCount !== 1) throw new Error('setCaseVersion changed no case row');
}
