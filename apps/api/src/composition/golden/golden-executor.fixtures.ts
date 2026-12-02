import { createPersistenceHandle, type DatabaseConnection } from '@sdris/database';
import type { InvestigationService } from '@sdris/investigation';
import { createInvestigationModule, type SecurityEvent } from '@sdris/investigation/composition';
import { parseTimestamp, type EntityId, type Timestamp } from '@sdris/shared-kernel';
import { createSyntheticIssuer, readTrustedEnvironment, type SyntheticIssuer } from '../identity';
import { syntheticPrincipalsFixture } from '../identity/synthetic-principals.fixtures';

/**
 * S0-09 WP-A: the test-only executor. It builds the real Investigation module over an existing database handle,
 * with scripted service ids and a scripted service clock, and an issuer that has a clock of its own (Owner decision
 * R1). It never creates a database: the entry test file owns the lifecycle and passes the handle (G2). Nothing in
 * this file is production code, and nothing here claims that id or clock consumption is contractual (G1).
 */

/** The two database handles an entry file passes in: the service connection and an observer for inspection. */
export interface GoldenDatabaseHandles {
  readonly connection: DatabaseConnection;
  readonly observer: DatabaseConnection;
}

/**
 * `throw`: a reading beyond the script is a failure (the mode the golden scenarios use).
 * `extend`: readings beyond the script continue deterministically (the mode characterization uses, because it has
 * to observe consumption it does not yet know).
 */
export type Exhaustion = 'throw' | 'extend';

export interface ScriptOptions {
  /** Values returned in order, before any default. */
  readonly script?: readonly string[];
  readonly exhaustion?: Exhaustion;
}

/**
 * The deterministic defaults, supplied by the entry test file (which may import `@sdris/testing`; a `*.fixtures.ts`
 * helper may not). `idAt` and `clockAt` give the unscripted reading at a position; `issuerClockValue` is the issuer's
 * own constant reading, so no handle ever expires and the service clock is never involved.
 */
export interface GoldenDefaults {
  readonly idAt: (position: number) => string;
  readonly clockAt: (position: number) => string;
  readonly issuerClockValue: string;
}

export interface GoldenRunOptions {
  readonly defaults: GoldenDefaults;
  readonly ids?: ScriptOptions;
  readonly clock?: ScriptOptions;
}

export interface Recorder {
  /** Number of readings since creation. */
  readonly reads: number;
  /** Readings returned so far, in order. */
  readonly values: readonly string[];
}

interface RecordingSource<T> extends Recorder {
  readonly source: () => T;
}

function recordingSource<T>(
  options: ScriptOptions | undefined,
  fallback: (position: number) => string,
  convert: (value: string) => T,
  what: string,
): RecordingSource<T> {
  const script = options?.script;
  const exhaustion = options?.exhaustion ?? 'throw';
  const values: string[] = [];
  return {
    get reads() {
      return values.length;
    },
    get values() {
      return values;
    },
    source: () => {
      const position = values.length;
      let value: string;
      if (script === undefined) {
        // Without a script every reading is the deterministic default.
        value = fallback(position);
      } else if (position < script.length) {
        value = script[position]!;
      } else if (exhaustion === 'extend') {
        value = fallback(position);
      } else {
        throw new RangeError(
          `the scripted ${what} sequence is exhausted at reading ${position + 1}`,
        );
      }
      values.push(value);
      return convert(value);
    },
  };
}

function toTimestamp(value: string): Timestamp {
  const parsed = parseTimestamp(value);
  if (!parsed.ok) throw new RangeError(`the scripted timestamp ${value} is invalid`);
  return parsed.value;
}

/** Consumption since the previous `mark()`; the executor's only measurement. */
export interface Consumption {
  readonly ids: number;
  readonly clock: number;
  readonly issuerClock: number;
  readonly securityEvents: number;
}

export interface GoldenRun {
  readonly service: InvestigationService;
  readonly issuer: SyntheticIssuer;
  readonly ids: Recorder;
  readonly clock: Recorder;
  /** The issuer's clock: a different recorder and a different function from the service clock. */
  readonly issuerClock: Recorder;
  readonly securityEvents: readonly SecurityEvent[];
  /** Consumption since the last mark (or since creation), and a new mark. */
  mark(): Consumption;
}

/**
 * Builds the module, the issuer and the scripted sources for one scenario over existing handles. The module is the
 * real service on real PostgreSQL; `source` is `test`, so audit rows are written exactly as in production but with
 * the test source.
 */
export function createGoldenRun(
  handles: GoldenDatabaseHandles,
  options: GoldenRunOptions,
): GoldenRun {
  const ids = recordingSource<EntityId<string>>(
    options.ids,
    options.defaults.idAt,
    (value) => value as EntityId<string>,
    'id',
  );
  const clock = recordingSource<Timestamp>(
    options.clock,
    options.defaults.clockAt,
    toTimestamp,
    'clock',
  );
  const issuerClock = recordingSource<Timestamp>(
    { script: [], exhaustion: 'extend' },
    () => options.defaults.issuerClockValue,
    toTimestamp,
    'issuer clock',
  );
  const securityEvents: SecurityEvent[] = [];
  const issuer = createSyntheticIssuer({
    environment: readTrustedEnvironment({ SDRIS_ENV: 'test', NODE_ENV: 'test' }),
    clock: issuerClock.source,
    principals: syntheticPrincipalsFixture,
    securityEvents: () => undefined,
  });
  const module = createInvestigationModule(createPersistenceHandle(handles.connection), {
    actorResolver: issuer.resolver,
    securityLog: { record: (event) => void securityEvents.push(event) },
    source: 'test',
    now: clock.source,
    newId: <TType extends string>() => ids.source() as EntityId<TType>,
  });
  let last = { ids: 0, clock: 0, issuerClock: 0, securityEvents: 0 };
  return {
    service: module.service,
    issuer,
    ids,
    clock,
    issuerClock,
    securityEvents,
    mark: () => {
      const now = {
        ids: ids.reads,
        clock: clock.reads,
        issuerClock: issuerClock.reads,
        securityEvents: securityEvents.length,
      };
      const delta = {
        ids: now.ids - last.ids,
        clock: now.clock - last.clock,
        issuerClock: now.issuerClock - last.issuerClock,
        securityEvents: now.securityEvents - last.securityEvents,
      };
      last = now;
      return delta;
    },
  };
}
