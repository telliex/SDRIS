import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { DEFAULT_IMPORT_LIMITS, ImportRejectedError } from '@sdris/evidence/composition';

/** Largest request the import endpoints accept: the batch limit plus multipart framing. */
export const MAX_REQUEST_BYTES = DEFAULT_IMPORT_LIMITS.maxBatchBytes + 1024 * 1024;

/**
 * Refuses a request whose declared Content-Length is over the batch limit, before any body is read. A request without a
 * Content-Length (chunked) is bounded by the per-file and per-part limits of the upload interceptors instead.
 */
@Injectable()
export class ContentLengthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | undefined> }>();
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
      throw new ImportRejectedError(
        'BATCH_TOO_LARGE',
        `The request is larger than ${MAX_REQUEST_BYTES} bytes.`,
      );
    }
    return true;
  }
}
