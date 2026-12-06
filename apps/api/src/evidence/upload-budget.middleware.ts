import { DEFAULT_IMPORT_LIMITS } from '@sdris/evidence/composition';
import type { ImportErrorDto } from '@sdris/evidence';

/** Largest request the upload endpoints accept: the batch limit plus multipart framing. */
export const MAX_REQUEST_BYTES = DEFAULT_IMPORT_LIMITS.maxBatchBytes + 1024 * 1024;

interface RequestLike {
  readonly headers: Record<string, string | string[] | undefined>;
  on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  on(event: 'error', listener: () => void): unknown;
  pause(): unknown;
  resume(): unknown;
  unpipe(): unknown;
  destroy(): unknown;
}
interface ResponseLike {
  readonly headersSent: boolean;
  status(code: number): ResponseLike;
  setHeader(name: string, value: string): unknown;
  json(body: unknown): unknown;
  once(event: 'finish' | 'close', listener: () => void): unknown;
}

const TOO_LARGE: ImportErrorDto = {
  code: 'BATCH_TOO_LARGE',
  message: `The request is larger than ${MAX_REQUEST_BYTES} bytes.`,
};

/**
 * Enforces the aggregate request budget WHILE the body is received, so a chunked upload without Content-Length cannot make
 * the per-file buffers add up to more than the budget. A declared length over the budget is refused before any byte is
 * read; otherwise the received bytes are counted and, at the first byte over the budget, the response is a controlled 413
 * and the connection is closed once it has been written. Nothing reaches the Evidence service. Per-file and ZIP limits
 * still apply inside the upload interceptors.
 */
export function uploadBudget(maxBytes: number = MAX_REQUEST_BYTES) {
  return (request: RequestLike, response: ResponseLike, next: () => void): void => {
    const declared = Number(request.headers['content-length']);
    let refused = false;
    const refuse = (): void => {
      if (refused) return;
      refused = true;
      if (!response.headersSent) {
        response
          .status(413)
          .json({ ...TOO_LARGE, message: `The request is larger than ${maxBytes} bytes.` });
      }
      // Detach whatever parser is reading the body (nothing more is buffered), then discard a bounded remainder so the
      // client can read the 413 instead of a connection reset, and close the connection afterwards.
      request.unpipe();
      request.resume();
      // The connection stays open only while the remainder is drained; a client that keeps sending past the hard cap below,
      // or stalls, is cut off after a few seconds.
      const timer = setTimeout(() => void request.destroy(), 5000);
      timer.unref();
      response.once('close', () => clearTimeout(timer));
    };
    if (Number.isFinite(declared) && declared > maxBytes) {
      refuse();
      return;
    }
    let received = 0;
    request.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > maxBytes) refuse();
      // Hard cap on the discarded remainder.
      if (received > maxBytes * 2) void request.destroy();
    });
    // A client that drops the connection mid-upload ends the request; the interceptors' own error handling cleans up.
    request.on('error', () => undefined);
    // A 'data' listener starts the flow; stop it until the upload interceptor attaches, so no chunk is lost in between.
    request.pause();
    next();
  };
}
