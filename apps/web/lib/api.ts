import { assertLoopbackApiUrl } from './loopback.mjs';
import type {
  FindingDraftDto,
  ImportBatchDto,
  ImportBatchSummaryDto,
  ImportErrorDto,
} from '@sdris/evidence';

/** Server-side base URL of the API (server components call it directly). */
export const apiBase = (): string =>
  assertLoopbackApiUrl(process.env.API_URL ?? 'http://127.0.0.1:4000');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function readJson<T>(response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T;
  let error: ImportErrorDto = {
    code: 'HTTP_ERROR',
    message: `The API answered ${response.status}.`,
  };
  try {
    error = (await response.json()) as ImportErrorDto;
  } catch {
    /* keep the generic error */
  }
  throw new ApiError(response.status, error.code, error.message);
}

export async function listBatches(): Promise<readonly ImportBatchSummaryDto[]> {
  return readJson(await fetch(`${apiBase()}/imports`, { cache: 'no-store' }));
}

export async function listCaseBatches(caseId: string): Promise<readonly ImportBatchSummaryDto[]> {
  return readJson(
    await fetch(`${apiBase()}/cases/${encodeURIComponent(caseId)}/imports`, { cache: 'no-store' }),
  );
}

export async function getBatch(id: string): Promise<ImportBatchDto | null> {
  const response = await fetch(`${apiBase()}/imports/${encodeURIComponent(id)}`, {
    cache: 'no-store',
  });
  if (response.status === 404) return null;
  return readJson(response);
}

export type { FindingDraftDto };
