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

/**
 * Request overrides are an allowlist, not a pass-through: only fields whose value shape is validated here may be sent. An
 * arbitrary field (`user`, `metadata`, `safety_identifier`, `service_tier` ...) would be an unscreened channel for data.
 */
function isApprovedOverride(key: string, value: unknown): boolean {
  if (key === 'temperature')
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2;
  if (key === 'top_p')
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
  return false;
}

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

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** True for an object literal or a null-prototype object: no class instance, no exotic prototype chain. */
function isPlainObject(value: unknown): value is object {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** A data property read exactly once; an accessor, a symbol key or a non-enumerable property is refused, never invoked. */
function dataEntries(source: object, label: string): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const key of Reflect.ownKeys(source)) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (typeof key !== 'string' || descriptor === undefined || !('value' in descriptor))
      throw new Error(`${label} must contain plain data properties only.`);
    out.push([key, descriptor.value as unknown]);
  }
  return out;
}

/**
 * Validates and copies the overrides in ONE pass: every value is read once, the check is made on the value that was read, and the
 * frozen copy is built from that same value. Inherited properties are ignored; accessors, `toJSON` and unapproved fields are refused.
 */
function snapshotOverrides(source: unknown): Readonly<Record<string, unknown>> {
  const copy: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  if (source === undefined) return Object.freeze(copy);
  if (!isPlainObject(source)) throw new Error('requestOverrides must be a plain object.');
  for (const [key, value] of dataEntries(source, 'requestOverrides')) {
    // Fixed messages: an unknown key is caller-controlled text and is never echoed.
    if (RESERVED_FIELDS.has(key))
      throw new Error('An override field is reserved and cannot be overridden.');
    if (key === 'reasoning') {
      if (!isPlainObject(value)) throw new Error('An override field is not an approved override.');
      const inner = dataEntries(value, 'reasoning');
      const effort = inner[0]?.[1];
      if (
        inner.length !== 1 ||
        inner[0]?.[0] !== 'effort' ||
        typeof effort !== 'string' ||
        !/^[a-z]{3,12}$/.test(effort)
      )
        throw new Error('An override field is not an approved override.');
      copy[key] = Object.freeze({ effort });
    } else if (isApprovedOverride(key, value)) copy[key] = value;
    else throw new Error('An override field is not an approved override.');
  }
  return Object.freeze(copy);
}

/** A fresh, inert copy of JSON-like data: accessors, `toJSON`, class instances and non-JSON values are refused. */
function plainJson(value: unknown, depth = 0): unknown {
  if (depth > 32) throw new Error('The request schema is nested too deeply.');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    // No caller-owned method is invoked: the array must be a genuine one, with only index properties that are plain data.
    if (Object.getPrototypeOf(value) !== Array.prototype)
      throw new Error('The request schema must be plain JSON data.');
    const keys = Reflect.ownKeys(value);
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) {
      const d = Object.getOwnPropertyDescriptor(value, String(i));
      if (d === undefined || !('value' in d))
        throw new Error('The request schema must be plain JSON data.');
      out.push(plainJson(d.value, depth + 1));
    }
    if (keys.length !== value.length + 1)
      throw new Error('The request schema must be plain JSON data.');
    return out;
  }
  if (isPlainObject(value))
    return Object.fromEntries(
      dataEntries(value, 'the request schema').map(([k, v]) => [k, plainJson(v, depth + 1)]),
    );
  throw new Error('The request schema must be plain JSON data.');
}

/**
 * OpenAI Responses API adapter (one attempt per call) using the platform `fetch`. It sends `store: false`, a strict
 * `json_schema` text format, no tools and no conversation state, and it never logs or returns the key, request or body.
 * Response and error shapes were checked against the OpenAI documentation read for AI-00/AI-01; fields the documentation
 * pages did not show (`usage` member names) are read defensively and are confirmed only by a live call (not run in AI-01).
 */
export class OpenAIResponsesProvider implements AIAnalysisProvider {
  readonly name: string;
  /** What this adapter DECLARES. The runner does not trust it: it asks the provenance registry instead. */
  readonly kind: ProviderKind;
  /** The host this instance was configured to call. Informational and untrusted: the runner records it, it proves nothing. */
  readonly endpointHost: string;
  readonly #apiKey: string;
  readonly #url: string;
  readonly #timeoutMs: number;
  readonly #maxBytes: number;
  readonly #fetch: typeof fetch;
  readonly #overrides: Readonly<Record<string, unknown>>;

  constructor(options: OpenAIResponsesProviderOptions) {
    // Every option is read EXACTLY ONCE; validation and use work on these locals, so a getter cannot change a value in between.
    if (typeof options !== 'object' || options === null)
      throw new Error('Provider options are required.');
    const apiKey: unknown = options.apiKey;
    const baseUrl: unknown = options.baseUrl;
    const timeout: unknown = options.requestTimeoutMs ?? 120_000;
    const maxBytes: unknown = options.maxResponseBytes ?? 2_000_000;
    const fetchImpl: unknown = options.fetchImpl;
    const overrides: unknown = options.requestOverrides;
    // Printable ASCII only: a key that cannot be sent as an HTTP header value must fail here, not as an ambiguous network error.
    if (typeof apiKey !== 'string' || !/^[!-~]+$/.test(apiKey)) {
      throw new Error(
        'A provider API key is required: printable ASCII characters only, no whitespace.',
      );
    }
    if (baseUrl !== undefined && typeof baseUrl !== 'string')
      throw new Error('The provider URL is not valid.');
    if (fetchImpl !== undefined && typeof fetchImpl !== 'function')
      throw new Error('fetchImpl must be a function.');
    if (
      typeof timeout !== 'number' ||
      !Number.isInteger(timeout) ||
      timeout < 1 ||
      timeout > 3_600_000
    )
      throw new Error('requestTimeoutMs must be an integer from 1 to 3600000.');
    if (
      typeof maxBytes !== 'number' ||
      !Number.isInteger(maxBytes) ||
      maxBytes < 1_024 ||
      maxBytes > 50_000_000
    )
      throw new Error('maxResponseBytes must be an integer from 1024 to 50000000.');
    // A frozen, validated COPY built from the values read above: later mutation of the caller's objects cannot change a request.
    this.#overrides = snapshotOverrides(overrides);
    this.#apiKey = apiKey;
    this.#url = resolveUrl(baseUrl);
    // These are CLAIMS only. Nothing here is accepted as proof of live execution: the runner reports every run as SIMULATED.
    const standard = fetchImpl === undefined && baseUrl === undefined;
    this.kind = standard ? 'REAL' : 'DETERMINISTIC_TEST';
    this.name = standard ? 'openai-responses' : 'openai-responses-unattested';
    this.#timeoutMs = timeout;
    this.#maxBytes = maxBytes;
    this.#fetch = (fetchImpl as typeof fetch | undefined) ?? fetch;
    this.endpointHost = new URL(this.#url).hostname;
    // An exact instance is frozen so its methods and fields cannot be replaced afterwards.
    if (new.target === OpenAIResponsesProvider) Object.freeze(this);
  }

  /** Never reveals the key (for example if the object is logged or serialised). */
  toJSON(): { name: string; kind: string } {
    return { name: this.name, kind: this.kind };
  }

  async analyze(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult> {
    // A fresh, application-owned body: every request field is read once into a primitive or an inert copy, `store` is a literal,
    // and nothing caller-controlled is spread into it (the overrides are the validated frozen copy made at construction).
    const model: unknown = request.model;
    const instructions: unknown = request.instructions;
    const input: unknown = request.input;
    const maxOutputTokens: unknown = request.maxOutputTokens;
    // The output schema object is read ONCE, then its name and schema once each: both come from the same object.
    const outputSchema: unknown = request.outputSchema;
    const schemaName: unknown = isObject(outputSchema) ? outputSchema.name : undefined;
    const rawSchema: unknown = isObject(outputSchema) ? outputSchema.schema : undefined;
    if (
      typeof model !== 'string' ||
      typeof instructions !== 'string' ||
      typeof input !== 'string' ||
      typeof schemaName !== 'string' ||
      typeof maxOutputTokens !== 'number' ||
      !Number.isInteger(maxOutputTokens)
    )
      throw new ProviderError('INTERNAL', 'DEFINITE_NOT_PROCESSED', 'The request was malformed.');
    let schema: unknown;
    try {
      schema = plainJson(rawSchema);
    } catch {
      throw new ProviderError(
        'INTERNAL',
        'DEFINITE_NOT_PROCESSED',
        'The request schema was not plain data.',
      );
    }
    const body = JSON.stringify({
      ...this.#overrides,
      model,
      instructions,
      input,
      store: false,
      max_output_tokens: maxOutputTokens,
      text: { format: { type: 'json_schema', name: schemaName, schema, strict: true } },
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
        // Receipt of an oversized body is not proof of a usable, terminally processed result: it may have been billed. UNKNOWN.
        throw new ProviderError(
          'MALFORMED_RESPONSE',
          'UNKNOWN',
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
      if (
        (errorCode !== null && QUOTA_CODES.has(errorCode)) ||
        (errorType !== null && QUOTA_CODES.has(errorType))
      )
        return new ProviderError('QUOTA_EXHAUSTED', 'DEFINITE_NOT_PROCESSED', label, opts);
      return new ProviderError('RATE_LIMITED', 'DEFINITE_NOT_PROCESSED', label, opts);
    }
    if (status >= 500) return new ProviderError('UNAVAILABLE', 'UNKNOWN', label, opts);
    return new ProviderError('REJECTED_REQUEST', 'DEFINITE_NOT_PROCESSED', label, opts);
  }

  #parseSuccess(text: string, httpStatus: number): ProviderResult {
    // A transport-level 200 is not proof that the model processed the request. A response that cannot be read as a known terminal
    // lifecycle state is an UNKNOWN outcome (it may have been billed), never PROCESSED.
    const ambiguous = (detail: string) =>
      new ProviderError('MALFORMED_RESPONSE', 'UNKNOWN', detail, { httpStatus });
    const malformed = (detail: string) =>
      new ProviderError('MALFORMED_RESPONSE', 'PROCESSED', detail, { httpStatus });
    let root: unknown;
    try {
      root = JSON.parse(text);
    } catch {
      throw ambiguous('The provider response was not valid JSON.');
    }
    if (typeof root !== 'object' || root === null)
      throw ambiguous('The provider response was not an object.');
    const r = root as Record<string, unknown>;
    const usage = parseUsage(r.usage);
    const modelResolved = typeof r.model === 'string' ? r.model.slice(0, 120) : null;
    const responseId = typeof r.id === 'string' ? r.id.slice(0, 120) : null;
    const common = { modelResolved, responseId, usage };

    // Only a completed response is read. Every other status is classified, never parsed.
    switch (r.status) {
      case 'completed':
        break;
      case 'incomplete': {
        const details =
          typeof r.incomplete_details === 'object' && r.incomplete_details !== null
            ? (r.incomplete_details as Record<string, unknown>)
            : {};
        return { kind: 'INCOMPLETE', reason: safeToken(details.reason), ...common };
      }
      case 'failed':
        throw new ProviderError(
          'UNAVAILABLE',
          'UNKNOWN',
          'The provider reported the response as failed.',
          { httpStatus },
        );
      case 'cancelled':
        throw new ProviderError(
          'PROVIDER_CANCELLED',
          'PROCESSED',
          'The provider reported the response as cancelled.',
          { httpStatus },
        );
      case 'queued':
      case 'in_progress':
        throw new ProviderError(
          'MALFORMED_RESPONSE',
          'UNKNOWN',
          'The provider response was not finished.',
          { httpStatus },
        );
      default:
        throw ambiguous('The provider response had an unsupported or missing status.');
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

// The adapter's behaviour cannot be patched after load: no one can replace `analyze` on the prototype to fake a real transport.
Object.freeze(OpenAIResponsesProvider.prototype);
Object.freeze(OpenAIResponsesProvider);
