import type { AuditMetadata, EntityId, EntityRef } from '@sdris/shared-kernel';
import type { LinkRole } from '../domain/investigation-case';
import type { TestStage } from '../domain/test-attempt';

export type InvestigationAuditAction = InvestigationAuditEntry['action'];

type AuditEnvelope = Pick<AuditMetadata, 'auditId' | 'occurredAt' | 'correlationId'> & {
  readonly actor: EntityRef<'Actor'>;
  readonly actorKind: 'HUMAN' | 'SYSTEM';
  readonly source: 'api' | 'test';
  readonly schemaVersion: 1;
};

export type InvestigationAuditEntry = AuditEnvelope &
  (
    | {
        readonly action: 'investigation.uut_registered';
        readonly subject: EntityRef<'UUT'>;
        readonly caseId: null;
        readonly details: null;
      }
    | {
        readonly action: 'investigation.test_attempt_registered';
        readonly subject: EntityRef<'TestAttempt'>;
        readonly caseId: null;
        readonly details: { readonly uutId: EntityId<'UUT'>; readonly stage: TestStage };
      }
    | {
        readonly action: 'investigation.case_opened';
        readonly subject: EntityRef<'InvestigationCase'>;
        readonly caseId: EntityId<'InvestigationCase'>;
        readonly details: { readonly uutId: EntityId<'UUT'> };
      }
    | {
        readonly action: 'investigation.attempt_linked';
        readonly subject: EntityRef<'InvestigationCase'>;
        readonly caseId: EntityId<'InvestigationCase'>;
        readonly details: {
          readonly attemptId: EntityId<'TestAttempt'>;
          readonly role: LinkRole;
          readonly versionBefore: number;
          readonly versionAfter: number;
        };
      }
  );
