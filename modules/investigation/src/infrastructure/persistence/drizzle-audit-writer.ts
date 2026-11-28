import { executorOf, type PersistenceHandle, type TransactionContext } from '@sdris/database';
import { timestampToDate } from '@sdris/shared-kernel';
import type { InvestigationAuditEntry } from '../../application/audit-entry';
import {
  AuditTransactionRequiredError,
  type AuditWriter,
} from '../../application/ports/audit-writer';
import type { TransactionToken } from '../../application/ports/transaction-scope';
import { auditRecord } from './schema';

export class DrizzleAuditWriter implements AuditWriter {
  constructor(private readonly persistence: PersistenceHandle) {}

  async record(entry: InvestigationAuditEntry, tx: TransactionToken): Promise<void> {
    if (tx === undefined) throw new AuditTransactionRequiredError();
    const executor = executorOf(this.persistence, tx as unknown as TransactionContext);
    await executor.insert(auditRecord).values({
      auditId: entry.auditId,
      action: entry.action,
      actorType: entry.actor.entityType,
      actorId: entry.actor.id,
      actorKind: entry.actorKind,
      subjectType: entry.subject.entityType,
      subjectId: entry.subject.id,
      caseId: entry.caseId,
      occurredAt: timestampToDate(entry.occurredAt),
      correlationId: entry.correlationId,
      causationId: null,
      source: entry.source,
      schemaVersion: entry.schemaVersion,
      details: entry.details,
    });
  }
}
