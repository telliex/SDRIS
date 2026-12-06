import {
  assertDisposableLocalTarget,
  createDatabase,
  createPersistenceHandle,
  resolveDatabaseUrl,
  type DatabaseConnection,
} from '@sdris/database';
import { createEvidenceModule, type EvidenceModule } from '@sdris/evidence/composition';
export interface ComposedEvidence extends EvidenceModule {
  close(): Promise<void>;
}

/**
 * Application composition root of the Evidence context (ADR-026: the only approved importer of `@sdris/evidence/composition`).
 *
 * **MVP v1 has no authentication.** The import API therefore starts only in a local or test environment on a disposable
 * local database: `SDRIS_ENV` exactly `local` or `test`, `NODE_ENV` not `production`, and a local development/test
 * database target. Anything else refuses to compose, before any connection is opened. This is a development guard, not
 * production authorization.
 */
export function composeEvidence(
  env: Readonly<Record<string, string | undefined>> = process.env,
  connection?: DatabaseConnection,
): ComposedEvidence {
  const databaseUrl = env.DATABASE_URL?.trim() || resolveDatabaseUrl(env as NodeJS.ProcessEnv);
  const refusal = new Error(
    'The Evidence import API has no authentication yet: it starts only with SDRIS_ENV=local or test, ' +
      'NODE_ENV not production and a local development or test database.',
  );
  // Positive match on the environment (a missing or misspelt value is a refusal), then the database target guard.
  if (env.SDRIS_ENV !== 'local' && env.SDRIS_ENV !== 'test') throw refusal;
  if (env.NODE_ENV?.trim().toLowerCase() === 'production') throw refusal;
  try {
    assertDisposableLocalTarget(databaseUrl, 'start the Evidence import API', {
      NODE_ENV: env.NODE_ENV,
    });
  } catch {
    throw refusal; // the database error text is not propagated: it could describe the target
  }
  const owned = connection === undefined;
  const database = connection ?? createDatabase(databaseUrl, { max: 5 });
  const module = createEvidenceModule(createPersistenceHandle(database));
  return { ...module, close: () => (owned ? database.close() : Promise.resolve()) };
}
