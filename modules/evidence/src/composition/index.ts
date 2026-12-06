import type { PersistenceHandle } from '@sdris/database';
import { createImportService, type ImportService } from '../application/import-service';
import { PgImportRepository } from '../infrastructure/persistence/pg-import-repository';

export type {
  ImportMetadata,
  ImportService,
  UploadedFileInput,
} from '../application/import-service';
export { ImportRejectedError } from '../domain/import-errors';
export type { ImportLimits, ImportRejectionCode } from '../domain/import-errors';
export { DEFAULT_IMPORT_LIMITS } from '../domain/import-errors';

/**
 * `@sdris/evidence/composition`: the entrypoint an approved application composition root uses to obtain the Evidence
 * import service. It exposes a factory and contracts only; the PostgreSQL adapter stays private to `src/infrastructure`.
 */
export interface EvidenceModule {
  readonly imports: ImportService;
}

export function createEvidenceModule(persistence: PersistenceHandle): EvidenceModule {
  return { imports: createImportService({ repository: new PgImportRepository(persistence) }) };
}
