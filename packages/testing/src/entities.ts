import type {
  CaseTestAttemptLinkDto,
  InvestigationCaseDto,
  TestAttemptDto,
  UutDto,
  UutRefDto,
} from '@sdris/contracts';
import { MISSING_ORDINAL, syntheticId } from './ids';
import { syntheticTimestamp } from './time';
import type { EntityRef, FixtureEntityRef, IdentifiedEntityRef, MissingEntityRef } from './types';

/**
 * Entity fixtures in the S0-07 contract shapes (specification 4.3). Timestamps strictly increase along every
 * chain: uuts t1..t3, attempts t10..t12, case t20, links t30..t31. Optional properties are omitted, never null.
 */
export interface EntityFixtures {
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

/** The id each identified symbolic reference stands for (a `missing.*` id names an entity that does not exist). */
export const ENTITY_IDS: Readonly<Record<IdentifiedEntityRef, string>> = Object.freeze({
  'uut.A': syntheticId('UUT', 1),
  'uut.B': syntheticId('UUT', 2),
  'uut.C': syntheticId('UUT', 3),
  'attempt.A1': syntheticId('TestAttempt', 1),
  'attempt.A2': syntheticId('TestAttempt', 2),
  'attempt.B1': syntheticId('TestAttempt', 3),
  'case.A': syntheticId('InvestigationCase', 1),
  'case.A.after_A1': syntheticId('InvestigationCase', 1),
  'case.A.linked': syntheticId('InvestigationCase', 1),
  'missing.uut': syntheticId('UUT', MISSING_ORDINAL),
  'missing.attempt': syntheticId('TestAttempt', MISSING_ORDINAL),
  'missing.case': syntheticId('InvestigationCase', MISSING_ORDINAL),
});

export const MISSING_ENTITY_REFS: readonly MissingEntityRef[] = Object.freeze([
  'missing.uut',
  'missing.attempt',
  'missing.case',
] as const);

/** Every symbolic reference of the registry, in a fixed order. */
export const ENTITY_REFS: readonly EntityRef[] = Object.freeze([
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
  ...MISSING_ENTITY_REFS,
]);

export function isEntityRef(value: unknown): value is EntityRef {
  return typeof value === 'string' && (ENTITY_REFS as readonly string[]).includes(value);
}

export function isFixtureEntityRef(value: unknown): value is FixtureEntityRef {
  return isEntityRef(value) && !(MISSING_ENTITY_REFS as readonly string[]).includes(value);
}

/** The id of a symbolic reference. */
export function entityId(ref: IdentifiedEntityRef): string {
  return ENTITY_IDS[ref];
}

const uutRef = (ref: 'uut.A' | 'uut.B'): UutRefDto => ({
  entityType: 'UUT',
  id: ENTITY_IDS[ref],
});

/** Builds the fixtures anew on every call; nothing is shared or mutable between calls. */
export function buildEntityFixtures(): EntityFixtures {
  const link = (
    attempt: 'attempt.A1' | 'attempt.A2',
    role: CaseTestAttemptLinkDto['role'],
    seconds: number,
  ): CaseTestAttemptLinkDto => ({
    caseId: ENTITY_IDS['case.A'],
    attemptId: ENTITY_IDS[attempt],
    uut: uutRef('uut.A'),
    role,
    linkedAt: syntheticTimestamp(seconds),
  });
  const caseA = (
    version: number,
    links: readonly CaseTestAttemptLinkDto[],
  ): InvestigationCaseDto => ({
    id: ENTITY_IDS['case.A'],
    uut: uutRef('uut.A'),
    openedAt: syntheticTimestamp(20),
    version,
    links,
  });
  return {
    'uut.A': {
      id: ENTITY_IDS['uut.A'],
      serialNumber: 'SYNTH-SN-0001',
      hostname: 'synth-host-01',
      createdAt: syntheticTimestamp(1),
    },
    'uut.B': { id: ENTITY_IDS['uut.B'], createdAt: syntheticTimestamp(2) },
    'uut.C': { id: ENTITY_IDS['uut.C'], serialNumber: '', createdAt: syntheticTimestamp(3) },
    'attempt.A1': {
      id: ENTITY_IDS['attempt.A1'],
      uut: uutRef('uut.A'),
      stage: 'IST',
      registeredAt: syntheticTimestamp(10),
    },
    'attempt.A2': {
      id: ENTITY_IDS['attempt.A2'],
      uut: uutRef('uut.A'),
      stage: 'SAT',
      externalExecutionReference: 'SYNTH-RUN-0002',
      registeredAt: syntheticTimestamp(11),
    },
    'attempt.B1': {
      id: ENTITY_IDS['attempt.B1'],
      uut: uutRef('uut.B'),
      stage: 'IST',
      registeredAt: syntheticTimestamp(12),
    },
    'case.A': caseA(1, []),
    'case.A.after_A1': caseA(2, [link('attempt.A1', 'INITIAL_FAILURE', 30)]),
    'case.A.linked': caseA(3, [
      link('attempt.A1', 'INITIAL_FAILURE', 30),
      link('attempt.A2', 'RETEST', 31),
    ]),
    'link.A1': link('attempt.A1', 'INITIAL_FAILURE', 30),
    'link.A2': link('attempt.A2', 'RETEST', 31),
  };
}
