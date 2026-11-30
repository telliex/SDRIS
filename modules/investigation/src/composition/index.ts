import type { PersistenceHandle } from '@sdris/database';
import {
  newEntityId,
  timestampFromDate,
  type EntityId,
  type Timestamp,
} from '@sdris/shared-kernel';
import type { SecurityLog } from '../application/access-control';
import type { ActorResolver } from '../application/ports/actor-resolver';
import type { TransactionScope } from '../application/ports/transaction-scope';
import {
  createInvestigationService,
  type InvestigationService,
} from '../application/investigation-service';
export type { GuardedCommand, SecurityEvent, SecurityLog } from '../application/access-control';
export type {
  ActorResolution,
  ActorResolver,
  VerifiedActor,
} from '../application/ports/actor-resolver';
import { assertAuditSchemaReady } from '../infrastructure/persistence/audit-schema-readiness';
import { DrizzleAuditWriter } from '../infrastructure/persistence/drizzle-audit-writer';
import { DrizzleInvestigationRepository } from '../infrastructure/persistence/drizzle-investigation-repository';
import { PersistenceTransactionScope } from '../infrastructure/persistence/persistence-transaction-scope';

/**
 * `@sdris/investigation/composition`: the one entrypoint an approved application composition root uses to
 * obtain a working Investigation module. It exposes a factory and contracts only. The persistence adapter,
 * its Drizzle tables and every ORM or driver type stay private to `src/infrastructure`.
 */
export interface InvestigationModule {
  readonly service: InvestigationService;
  /**
   * The startup boundary (S0-06 WP-05, specification 6.2 step 5): verifies the audit schema (columns, checks, key,
   * triggers) and rejects with `Error('Investigation audit schema is not ready.')` when it is not. A host calls it
   * before accepting traffic and refuses to start on rejection. It is also enforced without the host: every command
   * that needs a transaction runs the same check first (once, remembered after success), so a database without the
   * audit shape can never receive a write. The check does not verify trigger function bodies (accepted under
   * OBL-AUD-1).
   */
  assertStartupReady(): Promise<void>;
}

export interface InvestigationModuleOptions {
  /**
   * Verifies actor handles (S0-06 WP-03). Required: no composition can forget authentication, and the factory
   * throws without it. The application composition root passes the issuer's resolver.
   */
  readonly actorResolver: ActorResolver;
  /**
   * Receives one event per rejected call. Required, and responsible for containing its own failures: a failing
   * sink never changes a result (specification 4.7).
   */
  readonly securityLog: SecurityLog;
  /**
   * The audit `source` of this composition root (specification 4.6): a constant chosen by the code that composes the
   * module, never by a request. `api` for the API composition root, `test` for test-only compositions.
   */
  readonly source: 'api' | 'test';
  /** Clock override, mainly for tests. */
  readonly now?: () => Timestamp;
  /** Identifier generator override, mainly for tests. */
  readonly newId?: <TType extends string>() => EntityId<TType>;
}

function systemNow(): Timestamp {
  const result = timestampFromDate(new Date());
  if (!result.ok)
    throw new Error(`System clock produced an invalid timestamp: ${result.error.message}`);
  return result.value;
}

/** Runs the audit schema check before the first unit of work and remembers only a success. */
function readinessGate(persistence: PersistenceHandle): () => Promise<void> {
  let verified = false;
  let inFlight: Promise<void> | undefined;
  return () => {
    if (verified) return Promise.resolve();
    inFlight ??= assertAuditSchemaReady(persistence).then(
      () => {
        verified = true;
        inFlight = undefined;
      },
      (error: unknown) => {
        inFlight = undefined;
        throw error;
      },
    );
    return inFlight;
  };
}

export function createInvestigationModule(
  persistence: PersistenceHandle,
  options: InvestigationModuleOptions,
): InvestigationModule {
  const ready = readinessGate(persistence);
  const transactions = new PersistenceTransactionScope(persistence);
  const gated: TransactionScope = {
    run: async (work) => {
      await ready();
      return transactions.run(work);
    },
  };
  return {
    service: createInvestigationService({
      actorResolver: options.actorResolver,
      securityLog: options.securityLog,
      repository: new DrizzleInvestigationRepository(persistence),
      transactions: gated,
      audit: new DrizzleAuditWriter(persistence),
      source: options.source,
      now: options.now ?? systemNow,
      newId: options.newId ?? newEntityId,
    }),
    assertStartupReady: ready,
  };
}
