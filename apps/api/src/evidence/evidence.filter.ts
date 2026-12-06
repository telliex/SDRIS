import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { ImportRejectedError } from '@sdris/evidence/composition';
import type { ImportErrorDto } from '@sdris/evidence';

const TOO_LARGE = new Set([
  'INPUT_TOO_LARGE',
  'BATCH_TOO_LARGE',
  'ZIP_TOO_LARGE',
  'ZIP_ENTRY_TOO_LARGE',
  'ZIP_EXPANSION_LIMIT',
  'ANALYSIS_TOO_LARGE',
]);

const MULTER_STATUS: Readonly<Record<string, number>> = {
  LIMIT_FILE_SIZE: 413,
  LIMIT_FIELD_VALUE: 413,
  LIMIT_PART_COUNT: 413,
  LIMIT_FILE_COUNT: 400,
  LIMIT_FIELD_COUNT: 400,
  LIMIT_UNEXPECTED_FILE: 400,
};

interface ReplyLike {
  readonly headersSent?: boolean;
  status(code: number): ReplyLike;
  json(body: unknown): void;
}

/**
 * Turns every failure into `{ code, message }`. Import refusals and transport-limit errors carry their own safe message.
 * Anything else is reported as a generic INTERNAL_ERROR: neither the message (which can quote SQL, values or credentials)
 * nor the stack nor any log text leaves the server, and the log line names only the error class and a PostgreSQL code.
 */
@Catch()
export class EvidenceExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('EvidenceApi');

  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<ReplyLike>();
    // The upload budget may already have answered 413 and is closing the connection: never answer twice.
    if (reply.headersSent === true) return;
    const send = (status: number, body: ImportErrorDto): void => {
      reply.status(status).json(body);
    };
    if (exception instanceof ImportRejectedError) {
      send(TOO_LARGE.has(exception.code) ? 413 : 400, {
        code: exception.code,
        message: exception.message,
      });
      return;
    }
    const name = (exception as { name?: unknown } | null)?.name;
    const multerCode = (exception as { code?: unknown } | null)?.code;
    if (name === 'MulterError' && typeof multerCode === 'string') {
      send(MULTER_STATUS[multerCode] ?? 400, {
        code: multerCode,
        message: 'The upload exceeds a request limit or has an unexpected shape.',
      });
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const detail = String(
        (exception.getResponse() as { message?: unknown } | string)?.toString?.() ?? '',
      );
      // Nest turns multer limit errors into HttpExceptions: a file that is too large is 413; so is a field value that is too long.
      if (status === 413 || /field value too long/i.test(detail)) {
        send(413, { code: 'PAYLOAD_TOO_LARGE', message: 'The upload exceeds a size limit.' });
        return;
      }
      if (status === 403) {
        send(403, {
          code: 'FORBIDDEN',
          message: 'This API accepts only local (loopback) requests.',
        });
        return;
      }
      send(status, {
        code: status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST',
        message: status === 404 ? 'Not found.' : 'The request is not valid.',
      });
      return;
    }
    const pg = typeof multerCode === 'string' ? multerCode : 'n/a';
    this.logger.error(`unhandled ${typeof name === 'string' ? name : 'error'} (code ${pg})`);
    send(500, { code: 'INTERNAL_ERROR', message: 'The request could not be completed.' });
  }
}
