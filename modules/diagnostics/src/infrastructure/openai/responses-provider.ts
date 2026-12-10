import { cancellationOriginOf, categoryForCancellation } from '../../domain/provider-types';
import {
  NO_USAGE,
  ProviderError,
  type AIAnalysisProvider,
  type ProviderKind,
  type ProviderRequest,
  type ProviderResult,
  type ProviderUsage,
} from '../../application/provider-port';

export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

/** Request fields this adapter owns. A caller-supplied override can never replace them (no tools, no stored state, no chaining). */
const RESERVED_FIELDS = new Set([
  'model',
  'input',
  'instructions',
  'store',
  'text',
  'max_output_tokens',
  'tools',
  'tool_choice',
  'stream',
  'background',
  'previous_response_id',
  'conversation',
  'include',
  'metadata',
]);

export interface OpenAIResponsesProviderOptions {
  readonly apiKey: string;
  /** Test seam: only the OpenAI endpoint or a loopback HTTP address is accepted, so a key cannot be sent elsewhere. */
  readonly baseUrl?: string;
  readonly requestTimeoutMs?: number;
  /** Upper bound on the response body that will be read. */
  readonly maxResponseBytes?: number;
  readonly fetchImpl?: typeof fetch;
  /**
   * Extra request fields verified by the caller against the chosen model (for example a reasoning setting). The adapter does
   * not invent model-specific parameters; none is sent unless supplied here. Reserved fields are refused.
   */
  readonly requestOverrides?: Readonly<Record<string, unknown>>;
}

const isLoopback = (url: URL): boolean =>
  url.protocol === 'http:' &&
  (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]');

function resolveUrl(baseUrl: string | undefined): string {
  const candidate = baseUrl ?? OPENAI_RESPONSES_URL;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error('The provider URL is not valid.');
  }
  const isOpenAi = url.protocol === 'https:' && url.hostname === 'api.openai.com';
  if (!isOpenAi && !isLoopback(url)) {
    throw new Error('The provider URL must be the OpenAI API or a loopback address (tests only).');
  }
  return url.toString();
}

const safeToken = (value: unknown): string | null =>
  typeof value === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(value) ? value : null;

function parseRetryAfterMs(header: string | null, now: () => number): number | undefined {
  if (header === null || header.trim() === '') return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now());
}

const QUOTA_CODES = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'api_key_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
]);

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

function parseUsage(raw: unknown): ProviderUsage {
  if (typeof raw !== 'object' || raw === null) return NO_USAGE;
  const u = raw as Record<string, unknown>;
  const details =
    typeof u.output_tokens_details === 'object' && u.output_tokens_details !== null
      ? (u.output_tokens_details as Record<string, unknown>)
      : {};
  return {
    inputTokens: num(u.input_tokens),
    outputTokens: num(u.output_tokens),
    reasoningTokens: num(details.reasoning_tokens),
    totalTokens: num(u.total_tokens),
  };
}

const ERROR_BODY_MAX = 64 * 1024;

/** Error codes that mean the TCP/TLS connection was never established, so no request byte was sent. */
const PRE_TRANSMISSION_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** True only when every underlying cause is a connect-phase failure. Anything ambiguous is treated as possibly transmitted. */
function failedBeforeTransmission(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown; errors?: { code?: unknown }[] } } | null)
    ?.cause;
  if (cause === undefined || cause === null) return false;
  const codes = [
    cause.code,
    ...(Array.isArray(cause.errors) ? cause.errors.map((e) => e.code) : []),
  ].filter((c) => c !== undefined);
  return (
    codes.length > 0 && codes.every((c) => typeof c === 'string' && PRE_TRANSMISSION_CODES.has(c))
  );
}

/** Reads the body in chunks and stops at `maxBytes`, so an oversized or endless response is never buffered whole. */
async function readBounded(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ text: string; tooLarge: boolean }> {
  const reader = response.body?.getReader();
  if (reader === undefined) return { text: '', tooLarge: false };
  const chunks: Uint8Array[] = [];
  let total = 0;
  const onAbort = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { text: '', tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return { text: Buffer.concat(chunks).toString('utf8'), tooLarge: false };
}

/**
 * OpenAI Responses API adapter (one attempt per call) using the platform `fetch`. It sends `store: false`, a strict
 * `json_schema` text format, no tools and no conversation state, and it never logs or returns the key, request or body.
 * Response and error shapes were checked against the OpenAI documentation read for AI-00/AI-01; fields the documentation
 * pages did not show (`usage` member names) are read defensively and are confirmed only by a live call (not run in AI-01).
 */
export class OpenAIResponsesProvider implements AIAnalysisProvider {
  readonly name: string;
  /** `REAL` only when the target is the OpenAI API itself; a loopback stub used by tests is a `DETERMINISTIC_TEST`. */
  readonly kind: ProviderKind;
  readonly #apiKey: string;
  readonly #url: string;
  readonly #timeoutMs: number;
  readonly #maxBytes: number;
  readonly #fetch: typeof fetch;
  readonly #overrides: Readonly<Record<string, unknown>>;

  constructor(options: OpenAIResponsesProviderOptions) {
    if (options.apiKey.trim() === '' || /\s/.test(options.apiKey)) {
      throw new Error('A provider API key is required and must not contain whitespace.');
    }
    for (const key of Object.keys(options.requestOverrides ?? {})) {
      if (RESERVED_FIELDS.has(key))
        throw new Error(`The request field "${key}" is reserved and cannot be overridden.`);
    }
    this.#apiKey = options.apiKey;
    this.#url = resolveUrl(options.baseUrl);
    const real = new URL(this.#url).hostname === 'api.openai.com';
    this.kind = real ? 'REAL' : 'DETERMINISTIC_TEST';
    this.name = real ? 'openai-responses' : 'openai-responses-loopback-stub';
    this.#timeoutMs = options.requestTimeoutMs ?? 120_000;
    this.#maxBytes = options.maxResponseBytes ?? 2_000_000;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#overrides = options.requestOverrides ?? {};
  }

  /** Never reveals the key (for example if the object is logged or serialised). */
  toJSON(): { name: string; kind: string } {
    return { name: this.name, kind: this.kind };
  }

  async analyze(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult> {
    const body = JSON.stringify({
      ...this.#overrides,
      model: request.model,
      instructions: request.instructions,
      input: request.input,
      store: false,
      max_output_tokens: request.maxOutputTokens,
      text: {
        format: {
          type: 'json_schema',
          name: request.outputSchema.name,
          schema: request.outputSchema.schema,
          strict: true,
        },
      },
    });
    // Cancelled before anything was sent: definitely not processed.
    if (signal.aborted)
      throw this.#cancelled(
        signal,
        'DEFINITE_NOT_PROCESSED',
        'The call was cancelled before it started.',
      );
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);

    let response: Response;
    try {
      response = await this.#fetch(this.#url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.#apiKey}` },
        body,
        signal: combined,
        redirect: 'error',
      });
    } catch (error) {
      // Once the request may have been transmitted, cancellation and timeouts are UNKNOWN outcomes.
      if (signal.aborted)
        throw this.#cancelled(
          signal,
          'UNKNOWN',
          'The call was cancelled before a response arrived.',
        );
      if (timeout.aborted)
        throw new ProviderError(
          'ATTEMPT_TIMEOUT',
          'UNKNOWN',
          'The provider did not answer within the request timeout.',
          { cancellationOrigin: 'ATTEMPT_TIMEOUT' },
        );
      // Only a failure demonstrably before transmission (the connection was never established) is definite.
      if (failedBeforeTransmission(error))
        throw new ProviderError(
          'CONNECTION_FAILED',
          'DEFINITE_NOT_PROCESSED',
          'The connection to the provider could not be established.',
        );
      throw new ProviderError(
        'NETWORK',
        'UNKNOWN',
        'The provider connection failed after the request may have been sent.',
      );
    }

    let text: string;
    try {
      const read = await readBounded(
        response,
        response.ok ? this.#maxBytes : ERROR_BODY_MAX,
        combined,
      );
      if (read.tooLarge && response.ok)
        throw new ProviderError(
          'MALFORMED_RESPONSE',
          'PROCESSED',
          'The provider response was larger than the allowed size.',
          { httpStatus: response.status },
        );
      text = read.text;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (signal.aborted)
        throw this.#cancelled(
          signal,
          'UNKNOWN',
          'The call was cancelled while reading the response.',
        );
      if (timeout.aborted)
        throw new ProviderError(
          'ATTEMPT_TIMEOUT',
          'UNKNOWN',
          'The provider response was not completed within the request timeout.',
          { cancellationOrigin: 'ATTEMPT_TIMEOUT' },
        );
      throw new ProviderError('NETWORK', 'UNKNOWN', 'The provider response could not be read.');
    }

    if (!response.ok) throw this.#classifyHttpError(response, text);
    return this.#parseSuccess(text, response.status);
  }

  #cancelled(
    signal: AbortSignal,
    certainty: 'DEFINITE_NOT_PROCESSED' | 'UNKNOWN',
    detail: string,
  ): ProviderError {
    const origin = cancellationOriginOf(signal);
    return new ProviderError(categoryForCancellation(origin), certainty, detail, {
      cancellationOrigin: origin,
    });
  }

  #classifyHttpError(response: Response, text: string): ProviderError {
    const status = response.status;
    let errorCode: string | null = null;
    let errorType: string | null = null;
    try {
      const parsed = JSON.parse(text) as { error?: { code?: unknown; type?: unknown } };
      errorCode = safeToken(parsed.error?.code);
      errorType = safeToken(parsed.error?.type);
    } catch {
      /* the body is not used beyond two short tokens */
    }
    const label = `HTTP ${status}${errorCode !== null ? ` (${errorCode})` : ''}`;
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'), Date.now);
    const opts =
      retryAfterMs === undefined ? { httpStatus: status } : { httpStatus: status, retryAfterMs };
    if (status === 401 || status === 403)
      return new ProviderError('AUTH', 'DEFINITE_NOT_PROCESSED', label, opts);
    if (status === 429) {
      if ((errorCode !== null && QUOTA_CODES.has(errorCode)) || errorType === 'insufficient_quota')
        return new ProviderError('QUOTA_EXHAUSTED', 'DEFINITE_NOT_PROCESSED', label, opts);
      return new ProviderError('RATE_LIMITED', 'DEFINITE_NOT_PROCESSED', label, opts);
    }
    if (status >= 500) return new ProviderError('UNAVAILABLE', 'UNKNOWN', label, opts);
    return new ProviderError('REJECTED_REQUEST', 'DEFINITE_NOT_PROCESSED', label, opts);
  }

  #parseSuccess(text: string, httpStatus: number): ProviderResult {
    const malformed = (detail: string) =>
      new ProviderError('MALFORMED_RESPONSE', 'PROCESSED', detail, { httpStatus });
    let root: unknown;
    try {
      root = JSON.parse(text);
    } catch {
      throw malformed('The provider response was not valid JSON.');
    }
    if (typeof root !== 'object' || root === null)
      throw malformed('The provider response was not an object.');
    const r = root as Record<string, unknown>;
    const usage = parseUsage(r.usage);
    const modelResolved = typeof r.model === 'string' ? r.model.slice(0, 120) : null;
    const responseId = typeof r.id === 'string' ? r.id.slice(0, 120) : null;
    const common = { modelResolved, responseId, usage };

    if (r.status === 'failed')
      throw new ProviderError(
        'UNAVAILABLE',
        'UNKNOWN',
        'The provider reported the response as failed.',
        { httpStatus },
      );
    if (r.status === 'incomplete') {
      const details =
        typeof r.incomplete_details === 'object' && r.incomplete_details !== null
          ? (r.incomplete_details as Record<string, unknown>)
          : {};
      return { kind: 'INCOMPLETE', reason: safeToken(details.reason), ...common };
    }

    const parts: string[] = [];
    let refusal: string | null = null;
    if (Array.isArray(r.output)) {
      for (const item of r.output as unknown[]) {
        if (
          typeof item !== 'object' ||
          item === null ||
          (item as Record<string, unknown>).type !== 'message'
        )
          continue;
        const content = (item as Record<string, unknown>).content;
        if (!Array.isArray(content)) continue;
        for (const part of content as unknown[]) {
          if (typeof part !== 'object' || part === null) continue;
          const p = part as Record<string, unknown>;
          if (p.type === 'refusal' && typeof p.refusal === 'string') refusal = p.refusal;
          else if (p.type === 'output_text' && typeof p.text === 'string') parts.push(p.text);
        }
      }
    }
    if (refusal !== null) return { kind: 'REFUSED', refusalText: refusal.slice(0, 500), ...common };
    if (parts.length === 0) throw malformed('The provider response held no output text.');
    return { kind: 'COMPLETED', outputText: parts.join(''), ...common };
  }
}
