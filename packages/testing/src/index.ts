/**
 * `@sdris/testing`: synthetic, deterministic test fixtures (S0-08). Data, builders and nothing else: no scenario is
 * executed, no golden output exists and nothing here validates anything on behalf of production code. Test-only
 * package: production code never imports it.
 */
export type {
  AuditActionCategory,
  EntityKind,
  EntityRef,
  FixtureEntityRef,
  IdentifiedEntityRef,
  InvalidByTypeLinkRequest,
  InvalidByTypeScenario,
  MissingEntityRef,
  Operation,
  OrdinaryScenario,
  PrincipalKey,
  RaceScenario,
  RequestByOperation,
  RequestOf,
  Scenario,
  ScenarioClass,
  ScenarioOutcome,
  ScenarioRequirement,
} from './types';
export { MISSING_ORDINAL, createSequentialIdSource, syntheticId } from './ids';
export { createSyntheticClock, syntheticTimestamp } from './time';
export type { EntityFixtures } from './entities';
export {
  ENTITY_IDS,
  ENTITY_REFS,
  MISSING_ENTITY_REFS,
  buildEntityFixtures,
  entityId,
  isEntityRef,
  isFixtureEntityRef,
} from './entities';
export { buildScenarios } from './scenarios';
