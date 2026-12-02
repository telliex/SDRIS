import type { InvestigationErrorCode } from '@sdris/contracts';

/**
 * S0-09 WP-B: the typed Golden Expectation structures (specification 5) and the observed structures they are
 * compared with. Pure types, database-free, test-only. Nothing here imports `@sdris/testing` (the architecture
 * checker lets only test files do so); the golden spec file asserts that the mirrored literals equal the S0-08
 * types. Expected values are authored by people and are never derived from actual runtime output.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** A read that found nothing. In process the service answers `undefined`; the exchange policy says `null`. */
export interface AbsentMarker {
  readonly absent: true;
}

/**
 * One committed row of `investigation.audit_record`, in test-local properties (specification 5.1). Every one of the
 * 14 columns is present: the actor and subject type/id column pairs are grouped as entity references.
 *
 * | column          | property            |
 * | --------------- | ------------------- |
 * | audit_id        | auditId             |
 * | action          | action              |
 * | actor_type      | actor.entityType    |
 * | actor_id        | actor.id            |
 * | actor_kind      | actorKind           |
 * | subject_type    | subject.entityType  |
 * | subject_id      | subject.id          |
 * | case_id         | caseId              |
 * | occurred_at     | occurredAt          |
 * | correlation_id  | correlationId       |
 * | causation_id    | causationId         |
 * | source          | source              |
 * | schema_version  | schemaVersion       |
 * | details         | details             |
 *
 * No property is ever omitted: a SQL NULL is `null`, so "absent" and "null" cannot be confused.
 */
export interface AuditRow {
  readonly auditId: string;
  readonly action: string;
  readonly actor: { readonly entityType: string; readonly id: string };
  readonly actorKind: string;
  readonly subject: { readonly entityType: string; readonly id: string };
  readonly caseId: string | null;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly causationId: string | null;
  readonly source: string;
  readonly schemaVersion: number;
  readonly details: { readonly [key: string]: JsonValue } | null;
}

/** What a golden file authors for one audit row. The same shape as the observed row, on purpose. */
export type ExpectedAuditRow = AuditRow;

export interface LinkRow {
  readonly caseId: string;
  readonly attemptId: string;
  readonly uutId: string;
  readonly role: string;
  readonly linkedAt: string;
}

/**
 * L4: the persisted state after a step or a scenario. `caseVersions` maps a case id to its version. `links` is in
 * the rule order (linkedAt ascending, then attempt id, then role) and is compared order-sensitively.
 */
export interface PersistedState {
  readonly uutCount: number;
  readonly attemptCount: number;
  readonly caseCount: number;
  readonly linkCount: number;
  readonly caseVersions: { readonly [caseId: string]: number };
  readonly links: readonly LinkRow[];
  readonly auditTotal: number;
}
export type ExpectedState = PersistedState;

export type Outcome = 'success' | { readonly error: InvestigationErrorCode };

/**
 * L1 (`outcome`), L2 (`payload`) and L3 (`audit`) of one service call. For a success the payload is the projected
 * result (or `{ absent: true }` for a read that found nothing); for an error it is the error's `details`. A payload
 * of `undefined` means "no payload", and is compared as such.
 */
export interface ExpectedStep {
  readonly outcome: Outcome;
  readonly payload?: JsonValue | AbsentMarker;
  readonly audit: readonly ExpectedAuditRow[];
  /** Informational only (specification 10): never part of L1 to L4 and never closes OBL-SEC-1. */
  readonly securityEvents?: number;
}

export interface ObservedStep {
  readonly outcome: Outcome;
  readonly payload?: JsonValue | AbsentMarker;
  readonly audit: readonly AuditRow[];
  readonly securityEvents?: number;
}

/** The scripted readings a scenario declared, and what the run actually consumed (extra readings fail). */
export interface ScriptExpectation {
  readonly ids: readonly string[];
  readonly clock: readonly string[];
}
export interface ObservedConsumption {
  readonly ids: readonly string[];
  readonly clock: readonly string[];
}

/** An ordinary scenario: one step (two for the id-collision scenarios), then the final persisted state. */
export interface GoldenExpectation {
  /** Equals the S0-08 scenario id. */
  readonly id: string;
  /** S0-08 entity references, plus the test-only `case_version_max` setup of LA-11. */
  readonly setup: readonly string[];
  readonly script: ScriptExpectation;
  readonly steps: readonly ExpectedStep[];
  readonly persisted: ExpectedState;
}

export interface ObservedScenario {
  readonly consumption: ObservedConsumption;
  readonly steps: readonly ObservedStep[];
  readonly persisted: PersistedState;
}

// ---- LA-12: exactly two independently authored, complete winner branches (specification 11) -----------------------

/** The scripted readings of one writer. Each writer has its own module instance and its own scripts. */
export interface RaceWriterScript {
  readonly ids: readonly string[];
  readonly clock: readonly string[];
}

/** What one writer answered: L1 and L2 only. The audit rows of both writers are one Audit Delta, in the branch. */
export interface RaceWriterStep {
  readonly outcome: Outcome;
  readonly payload?: JsonValue | AbsentMarker;
}

/** One complete outcome of the race: both writers, the whole Audit Delta, and the final persisted state. */
export interface RaceBranch {
  readonly writerA: RaceWriterStep;
  readonly writerB: RaceWriterStep;
  readonly audit: readonly ExpectedAuditRow[];
  readonly persisted: ExpectedState;
}

export interface LinkRaceExpectation {
  readonly id: string;
  readonly setup: readonly string[];
  readonly writers: readonly [RaceWriterScript, RaceWriterScript];
  /** `A`: writer A wins. `B`: writer B wins. There is no third branch. */
  readonly branches: { readonly A: RaceBranch; readonly B: RaceBranch };
}

export interface ObservedRace {
  readonly consumption: readonly [ObservedConsumption, ObservedConsumption];
  readonly writerA: RaceWriterStep;
  readonly writerB: RaceWriterStep;
  /** The whole Audit Delta of the race (rows added by both writers). */
  readonly audit: readonly AuditRow[];
  readonly persisted: PersistedState;
}

// ---- comparison results ---------------------------------------------------------------------------------------------

export type Layer = 'L1' | 'L2' | 'L3' | 'L4' | 'SCRIPT' | 'RACE';

/** One difference: where, what was expected and what was observed. A comparison never throws on a difference. */
export interface Mismatch {
  readonly layer: Layer;
  readonly path: string;
  readonly expected: unknown;
  readonly actual: unknown;
  readonly message: string;
}

export interface ScenarioComparison {
  readonly mismatches: readonly Mismatch[];
  /** Informational differences (security-event counts); they never make a comparison fail. */
  readonly informational: readonly Mismatch[];
}

export type RaceBranchName = 'A' | 'B';
export interface RaceComparison {
  /** The branch selected from the observed outcomes; `undefined` when no single winner can be identified. */
  readonly branch: RaceBranchName | undefined;
  readonly mismatches: readonly Mismatch[];
}
