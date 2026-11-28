import type { InvestigationAuditEntry } from '../audit-entry';
import type { TransactionToken } from './transaction-scope';

export class AuditTransactionRequiredError extends Error {
  constructor() {
    super('Investigation audit writes require an active transaction token.');
    this.name = 'AuditTransactionRequiredError';
  }
}

/** Records the mutation using the token of the current Investigation transaction callback. */
export interface AuditWriter {
  record(entry: InvestigationAuditEntry, tx: TransactionToken): Promise<void>;
}
