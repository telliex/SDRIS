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

export interface EvidenceModuleOptions {
  /**
   * Overrides the parser revision recorded with each analysis. For tests only: production composition never passes it, so
   * every stored analysis names the revision of the code that produced it.
   */
  readonly parserRevisionForTests?: string | undefined;
}

export function createEvidenceModule(
  persistence: PersistenceHandle,
  options: EvidenceModuleOptions = {},
): EvidenceModule {
  return {
    imports: createImportService({
      repository: new PgImportRepository(persistence),
      parserRevision: options.parserRevisionForTests,
    }),
  };
}
