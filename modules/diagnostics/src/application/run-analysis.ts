import { createHash } from 'node:crypto';
import { newEntityId } from '@sdris/shared-kernel';
import { actionById } from '../domain/actions';
import { deepCopy, deepFreeze } from '../domain/freeze';
import { canonicalJson, sha256Hex } from '../domain/canonical';
import { CostLedger, costOf, type AnalysisPricing } from '../domain/cost';
import type { EvidenceSnapshot } from '../domain/evidence-snapshot';
import {
  assessSufficiency,
  fingerprintSnapshot,
  prepareInput,
  projectionFingerprint,
  type InputManifest,
} from '../domain/input-manifest';
import { DEFAULT_ANALYSIS_LIMITS, estimateTokens, type AnalysisLimits } from '../domain/limits';
import { OUTPUT_JSON_SCHEMA, OUTPUT_SCHEMA_NAME } from '../domain/output';
import { buildPrompt } from '../domain/prompt';
import {
  CancellationReason,
  cancellationOriginOf,
  categoryForCancellation,
  type CancellationOrigin,
  type ProviderOutcomeCertainty,
} from '../domain/provider-types';
import type {
  AnalysisRecord,
  ApprovedCheck,
  BlockReason,
  FailureCategory,
  RejectedOutput,
  ResolvedCitation,
  RetryStoppedBy,
  UntrustedRationale,
} from '../domain/result';
import {
  MANIFEST_REVISION,
  OUTPUT_SCHEMA_REVISION,
  PROMPT_REVISION,
  RESULT_SCHEMA_REVISION,
  VALIDATION_RULES_REVISION,
} from '../domain/revisions';
import {
  jsonStringLeaves,
  screenSensitiveContent,
  type ScreeningResult,
  type SensitiveHit,
} from '../domain/screening';
import { validateEvidenceSnapshot } from '../domain/snapshot-validation';
import { validateModelText } from '../domain/validation';
import { ProviderError, type AIAnalysisProvider, type ProviderResult } from './provider-port';

export type { AnalysisPricing } from '../domain/cost';

export interface AnalysisRunnerConfig {
  readonly provider: AIAnalysisProvider;
  /** Required, with no default: the application does not assume a model. */
  readonly model: string;
  readonly pricing: AnalysisPricing;
  readonly limits?: Partial<AnalysisLimits>;
  /** Overall execution deadline across all attempts. */
  readonly deadlineMs?: number;
  /** Timeout of one attempt (also bounded by the remaining deadline). */
  readonly attemptTimeoutMs?: number;
  /** 1 to 3. Only a request known not to have been processed is ever attempted again. */
  readonly maxAttempts?: number;
  /** Delay between attempts that follow a definite non-processing; a provider's Retry-After is never shortened by it. */
  readonly backoff?: { readonly baseMs: number; readonly maxMs: number };
  /** Injectable for tests. */
  readonly clock?: {
    readonly now: () => Date;
    readonly monotonicMs: () => number;
    readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly random: () => number;
  };
  readonly newAnalysisId?: () => string;
}

export interface ConfigIssue {
  /** The configuration field, never its value. */
  readonly field: string;
  readonly code:
    | 'MISSING'
    | 'NOT_FINITE'
    | 'NOT_AN_INTEGER'
    | 'OUT_OF_RANGE'
    | 'INVALID_FORMAT'
    | 'SENSITIVE_VALUE';
}

/** Thrown when the runner is created with an invalid configuration. A safety budget is never disabled silently. */
export class AnalysisConfigError extends Error {
  constructor(readonly issues: readonly ConfigIssue[]) {
    super(
      `The analysis configuration is invalid (${issues.map((i) => `${i.field}: ${i.code}`).join(', ')}).`,
    );
    this.name = 'AnalysisConfigError';
  }
}

/**
 * Why this execution is being started. A second execution after an UNKNOWN outcome is never implicit: the caller must name
 * the unresolved run it is deliberately re-executing, accepting that the earlier request may already have been billed.
 */
export type ExecutionIntent =
  | { readonly kind: 'NEW' }
  | { readonly kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME'; readonly previousAnalysisId: string };

export interface RunRequest {
  /** The caller must state that the evidence is synthetic; without it nothing is sent. */
  readonly syntheticDataDeclared: boolean;
  /** Within one runner instance, the same key never causes a second provider call (in-memory scope only). */
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
  readonly intent?: ExecutionIntent;
  /** Lets a future persistence layer create the run (and its id) before execution. A UUID; generated when omitted. */
  readonly analysisId?: string;
}

export interface AnalysisRunner {
  /**
   * Rejects with a `SnapshotValidationError` for a malformed snapshot. Every other operational outcome is a record.
   * In-memory scope only: concurrent-analysis exclusion, idempotency and the unknown-outcome guard are lost on restart and
   * make no exactly-once claim.
   */
  run(snapshot: EvidenceSnapshot, request: RunRequest): Promise<AnalysisRecord>;
}

const HARD_MAX_ATTEMPTS = 3;
const REJECTED_TEXT_MAX = 8_000;
/** Fail-closed bounds: when full, new work is refused; nothing is evicted, so replay protection is never silently lost. */
const COMPLETED_CACHE_MAX = 1_000;
const UNRESOLVED_MAX = 200;
/** Conservative allowance for protocol framing and fields the estimate does not see. An estimate, never a bill. */
const REQUEST_OVERHEAD_TOKENS = 256;
const PROVIDER_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
const HOST_NAME = /^[A-Za-z0-9.:-]{1,253}$/;
/** Provider-returned identifiers are accepted only as opaque tokens. */
const SAFE_RESPONSE_ID = /^[A-Za-z0-9_.:/-]{1,128}$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

const defaultClock = {
  now: () => new Date(),
  monotonicMs: () => performance.now(),
  sleep: (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new Error('aborted'));
      const timer = setTimeout(() => resolve(), ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        },
        { once: true },
      );
    }),
  random: () => Math.random(),
};

/**
 * Every configuration value is read EXACTLY ONCE into this plain snapshot; validation and execution use only the snapshot, so a
 * getter, a proxy or a later mutation of the caller's objects cannot change what was validated.
 */
interface ConfigSnapshot {
  readonly model: unknown;
  readonly pricing: { readonly input: unknown; readonly output: unknown; readonly label: unknown };
  readonly limits: AnalysisLimits;
  readonly deadlineMs: unknown;
  readonly attemptTimeoutMs: unknown;
  readonly maxAttempts: unknown;
  readonly backoff: { readonly baseMs: unknown; readonly maxMs: unknown };
  readonly provider: {
    readonly ref: AIAnalysisProvider;
    readonly analyze: unknown;
    readonly name: unknown;
    readonly kind: unknown;
    readonly endpointHost: unknown;
  };
}

function snapshotConfig(config: AnalysisRunnerConfig): ConfigSnapshot {
  const pricing = (config.pricing ?? {}) as Partial<AnalysisPricing>;
  const backoff = config.backoff ?? { baseMs: 1_000, maxMs: 30_000 };
  // The provider object is read ONCE; its method and the receiver it is later called with come from this same object.
  const providerRef = config.provider;
  const provider = providerRef as unknown as Record<string, unknown> | undefined;
  return {
    model: config.model,
    pricing: {
      input: pricing.inputUsdPerMTok,
      output: pricing.outputUsdPerMTok,
      label: pricing.label,
    },
    limits: { ...DEFAULT_ANALYSIS_LIMITS, ...config.limits },
    deadlineMs: config.deadlineMs ?? 240_000,
    attemptTimeoutMs: config.attemptTimeoutMs ?? 120_000,
    maxAttempts: config.maxAttempts ?? 2,
    backoff: { baseMs: backoff.baseMs, maxMs: backoff.maxMs },
    provider: {
      ref: providerRef,
      analyze: provider?.analyze,
      name: provider?.name,
      kind: provider?.kind,
      endpointHost: provider?.endpointHost,
    },
  };
}

/** Explicit bounds for every budget, price, retry count, deadline and timeout. NaN, Infinity, zero and negative values are refused. */
function validateRunnerConfig(c: ConfigSnapshot): void {
  const issues: ConfigIssue[] = [];
  const limits = c.limits;
  const number = (
    field: string,
    value: unknown,
    min: number,
    max: number,
    integer: boolean,
    exclusiveMin = false,
  ) => {
    if (typeof value !== 'number' || Number.isNaN(value) || !Number.isFinite(value))
      return void issues.push({ field, code: 'NOT_FINITE' });
    if (integer && !Number.isInteger(value))
      return void issues.push({ field, code: 'NOT_AN_INTEGER' });
    if (value > max || (exclusiveMin ? value <= min : value < min))
      issues.push({ field, code: 'OUT_OF_RANGE' });
  };
  // Metadata that is copied into a record or sent to a provider is screened here, so a credential can never become a record field.
  const text = (field: string, value: unknown, pattern: RegExp, maxLength: number) => {
    if (typeof value !== 'string' || value.length > maxLength || !pattern.test(value))
      return void issues.push({ field, code: 'INVALID_FORMAT' });
    if (screenSensitiveContent([value]).blocked) issues.push({ field, code: 'SENSITIVE_VALUE' });
  };
  text('model', c.model, MODEL_ID, 100);
  number('pricing.inputUsdPerMTok', c.pricing.input, 0, 1_000, false);
  number('pricing.outputUsdPerMTok', c.pricing.output, 0, 1_000, false);
  if (
    typeof c.pricing.label !== 'string' ||
    c.pricing.label.trim() === '' ||
    c.pricing.label.length > 64
  )
    issues.push({ field: 'pricing.label', code: 'INVALID_FORMAT' });
  else if (screenSensitiveContent([c.pricing.label]).blocked)
    issues.push({ field: 'pricing.label', code: 'SENSITIVE_VALUE' });
  number('limits.maxItems', limits.maxItems, 1, 500, true);
  number('limits.maxItemChars', limits.maxItemChars, 20, 4_000, true);
  number('limits.maxAttributeChars', limits.maxAttributeChars, 10, 2_000, true);
  number('limits.maxInputTokens', limits.maxInputTokens, 1, 2_000_000, true);
  number('limits.maxOutputTokens', limits.maxOutputTokens, 16, 128_000, true);
  number('limits.maxCostUsd', limits.maxCostUsd, 0, 1_000, false, true);
  number('deadlineMs', c.deadlineMs, 1, 3_600_000, true);
  number('attemptTimeoutMs', c.attemptTimeoutMs, 1, 3_600_000, true);
  number('maxAttempts', c.maxAttempts, 1, HARD_MAX_ATTEMPTS, true);
  number('backoff.baseMs', c.backoff.baseMs, 0, 600_000, true);
  number('backoff.maxMs', c.backoff.maxMs, 0, 3_600_000, true);
  if (
    typeof c.backoff.baseMs === 'number' &&
    typeof c.backoff.maxMs === 'number' &&
    c.backoff.maxMs < c.backoff.baseMs
  )
    issues.push({ field: 'backoff.maxMs', code: 'OUT_OF_RANGE' });
  if (typeof c.provider.analyze !== 'function') issues.push({ field: 'provider', code: 'MISSING' });
  else {
    text('provider.name', c.provider.name, PROVIDER_NAME, 64);
    if (c.provider.kind !== 'REAL' && c.provider.kind !== 'DETERMINISTIC_TEST')
      issues.push({ field: 'provider.kind', code: 'INVALID_FORMAT' });
    if (c.provider.endpointHost !== undefined)
      text('provider.endpointHost', c.provider.endpointHost, HOST_NAME, 253);
  }
  if (issues.length > 0) throw new AnalysisConfigError(issues);
}

function mergeHits(...lists: readonly (readonly SensitiveHit[])[]): SensitiveHit[] {
  const merged = new Map<string, number>();
  for (const list of lists)
    for (const h of list) merged.set(h.category, Math.max(merged.get(h.category) ?? 0, h.count));
  return [...merged].map(([category, count]) => ({
    category: category as SensitiveHit['category'],
    count,
  }));
}

/** Screens the exact representation that would be sent: the instructions, the payload, their serialisation and every decoded string. */
function screenProviderRequest(instructions: string, input: string): ScreeningResult {
  const texts = [instructions, input, JSON.stringify({ instructions, input })];
  try {
    const leaves = jsonStringLeaves(JSON.parse(input));
    texts.push(...leaves, leaves.join('\n'));
  } catch {
    /* the payload is built by this module; an unparsable one is screened as plain text above */
  }
  return screenSensitiveContent(texts);
}

/**
 * Replaces a record that failed the final serialisation screen. It is REBUILT from a whitelist of fields that are fixed,
 * validated identifiers or counts; nothing is spread from the failing record. The original failure certainty is preserved:
 * a withheld record never claims "processed" when the outcome was unknown or definitely not processed.
 */
function withheldRecord(record: AnalysisRecord): AnalysisRecord {
  const certainty: ProviderOutcomeCertainty =
    record.failure?.certainty ??
    (record.provenance.responseObserved
      ? 'PROCESSED'
      : record.inference.providerCalls > 0
        ? 'UNKNOWN'
        : 'DEFINITE_NOT_PROCESSED');
  const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
  const nullable = (n: unknown): number | null =>
    typeof n === 'number' && Number.isFinite(n) ? n : null;
  const cost = record.cost;
  const usage = record.usage;
  // Even the identifiers and the timestamp are re-validated: a field that fails its format is replaced by a fixed placeholder.
  const safe = (value: unknown, pattern: RegExp, fallback: string): string =>
    typeof value === 'string' && pattern.test(value) && !screenSensitiveContent([value]).blocked
      ? value
      : fallback;
  return {
    schemaVersion: RESULT_SCHEMA_REVISION,
    analysisId: safe(record.analysisId, UUID, '00000000-0000-4000-8000-000000000000'),
    batchId: safe(record.batchId, /^[A-Za-z0-9_.:-]{1,128}$/, 'withheld'),
    createdAt: safe(record.createdAt, ISO_TIMESTAMP, '1970-01-01T00:00:00.000Z'),
    status: 'FAILED',
    advisory: true,
    authority: record.authority,
    inference: {
      mode: record.inference.mode,
      liveInference: false,
      providerCalls: count(record.inference.providerCalls),
      notice: 'The record was withheld by the final serialisation screen.',
    },
    // Every provider field is a fixed placeholder: nothing configured or returned is copied into a withheld record.
    provider: {
      name: 'withheld',
      claimedKind: record.provider.claimedKind === 'REAL' ? 'REAL' : 'DETERMINISTIC_TEST',
      modelRequested: 'withheld',
      modelResolved: null,
      responseId: null,
      store: false,
    },
    provenance: {
      claimedProvider: 'withheld',
      configuredEndpointHost: null,
      responseObserved: record.provenance.responseObserved === true,
      executionMode: 'SIMULATED',
      transportAttested: false,
      note: 'The record was withheld by the final serialisation screen.',
    },
    revisions: {
      record: RESULT_SCHEMA_REVISION,
      prompt: PROMPT_REVISION,
      outputSchema: OUTPUT_SCHEMA_REVISION,
      validationRules: VALIDATION_RULES_REVISION,
      manifest: MANIFEST_REVISION,
      parser: [],
      pricing: 'withheld',
    },
    evidenceSnapshotFingerprint: null,
    input: {
      manifestFingerprint: null,
      truncated: record.input.truncated === true,
      itemCount: count(record.input.itemCount),
      estimatedInputTokens: count(record.input.estimatedInputTokens),
      manifest: null,
    },
    insufficiency: null,
    blocked: null,
    failure: {
      category: 'INTERNAL',
      certainty,
      detail: 'The finished record matched a sensitive-content pattern and was withheld.',
      httpStatus: null,
      cancellationOrigin: null,
      retryAfterMs: null,
      retryStoppedBy: null,
    },
    approvedChecks: [],
    untrustedRationales: [],
    applicationLimitations: ['The record was withheld by the final serialisation screen.'],
    usage: {
      reportedResponses: count(usage.reportedResponses),
      inputTokens: nullable(usage.inputTokens),
      outputTokens: nullable(usage.outputTokens),
      reasoningTokens: nullable(usage.reasoningTokens),
      totalTokens: nullable(usage.totalTokens),
      attempts: count(usage.attempts),
      complete: usage.complete === true,
    },
    cost: {
      knownUsd: nullable(cost.knownUsd),
      complete: cost.complete === true,
      unknownExposureUsd: count(cost.unknownExposureUsd),
      estimatedExposureUsd: count(cost.estimatedExposureUsd),
      budgetUsd: count(cost.budgetUsd),
      pricingLabel: 'withheld',
    },
    latencyMs: count(record.latencyMs),
    syntheticDataDeclared: record.syntheticDataDeclared === true,
    validationStatus: 'NOT_VALIDATED',
    output: null,
    rejectedOutput: null,
    validation: null,
    resolvedCitations: [],
  };
}

/** Reads every field of the caller's request exactly once into a frozen copy (the intent is copied field by field). */
function captureRequest(raw: RunRequest): RunRequest {
  const source = (raw ?? {}) as Partial<RunRequest>;
  const intent = source.intent;
  return Object.freeze({
    syntheticDataDeclared: source.syntheticDataDeclared as boolean,
    idempotencyKey: source.idempotencyKey,
    signal: source.signal,
    analysisId: source.analysisId,
    intent:
      intent === undefined
        ? undefined
        : intent.kind === 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME'
          ? Object.freeze({
              kind: 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME' as const,
              previousAnalysisId: intent.previousAnalysisId,
            })
          : Object.freeze({ kind: 'NEW' as const }),
  });
}

export function createAnalysisRunner(config: AnalysisRunnerConfig): AnalysisRunner {
  const snap = snapshotConfig(config);
  validateRunnerConfig(snap);
  const limits: AnalysisLimits = Object.freeze({ ...snap.limits });
  /** Validated once, then immutable: later changes to the caller's objects cannot alter a budget, a price or a model. */
  const model = snap.model as string;
  const pricing: AnalysisPricing = Object.freeze({
    inputUsdPerMTok: snap.pricing.input as number,
    outputUsdPerMTok: snap.pricing.output as number,
    label: snap.pricing.label as string,
  });
  const provider = snap.provider.ref;
  const analyzeFn = snap.provider.analyze as AIAnalysisProvider['analyze'];
  /** What the provider said about itself, captured ONCE: a later change to the provider object cannot alter a record. */
  const claimed = {
    name: snap.provider.name as string,
    kind: snap.provider.kind as 'REAL' | 'DETERMINISTIC_TEST',
    host: (snap.provider.endpointHost ?? null) as string | null,
  };
  const clock = config.clock ?? defaultClock;
  const deadlineMs = snap.deadlineMs as number;
  const attemptTimeoutMs = snap.attemptTimeoutMs as number;
  const maxAttempts = snap.maxAttempts as number;
  const backoff = Object.freeze({
    baseMs: snap.backoff.baseMs as number,
    maxMs: snap.backoff.maxMs as number,
  });
  const newId = config.newAnalysisId ?? (() => newEntityId<'AIAnalysisRun'>());
  const inFlight = new Map<string, { fingerprint: string; promise: Promise<AnalysisRecord> }>();
  const completed = new Map<string, { fingerprint: string; record: AnalysisRecord }>();
  /** batchId -> the run whose outcome is unknown and has not been deliberately re-executed. */
  const unresolvedUnknown = new Map<string, string>();
  /** batchId -> the analysis currently executing. Different idempotency keys do not bypass this. */
  const activeBatches = new Map<string, string>();

  async function execute(
    snapshot: EvidenceSnapshot,
    request: RunRequest,
    analysisId: string,
    early: { reason: BlockReason; detail: string } | null,
  ): Promise<AnalysisRecord> {
    const startedMonotonic = clock.monotonicMs();
    const prepared = prepareInput(snapshot, limits);
    const manifest = prepared.manifest;
    const prompt = buildPrompt(manifest);
    // Counts the instructions, the payload and the serialised output schema (all sent), in UTF-8 bytes, plus a fixed allowance for framing.
    const estimatedInputTokens =
      estimateTokens(
        Buffer.byteLength(prompt.instructions) +
          Buffer.byteLength(prompt.input) +
          Buffer.byteLength(JSON.stringify(OUTPUT_JSON_SCHEMA)),
      ) + REQUEST_OVERHEAD_TOKENS;
    const ledger = new CostLedger(
      pricing,
      limits.maxCostUsd,
      estimatedInputTokens,
      limits.maxOutputTokens,
    );
    let attempts = 0;
    let providerCalls = 0;
    let modelResolved: string | null = null;
    let responseId: string | null = null;
    let receivedResponse = false;
    /** The manifest text and the fingerprints are carried in a record only after the evidence has passed screening. */
    let manifestVisible = false;

    const common = (status: AnalysisRecord['status']) => {
      const cost = ledger.cost();
      return {
        schemaVersion: RESULT_SCHEMA_REVISION,
        analysisId,
        batchId: snapshot.batchId,
        createdAt: clock.now().toISOString(),
        status,
        advisory: true as const,
        authority: {
          level: 'OBSERVATIONS_AND_HYPOTHESES_ONLY' as const,
          confirmedDiagnosis: false as const,
          engineerApprovedRca: false as const,
          semanticSupportVerified: false as const,
          prose: 'UNTRUSTED_ADVISORY_TEXT' as const,
          forbiddenDecisions: [
            'CONFIRMED_RCA',
            'APPROVED_REPAIR',
            'MANUFACTURING_PASS_FAIL',
            'SHIPMENT_CLEARANCE',
            'RELEASE_AUTHORIZATION',
          ] as const,
        },
        // AI-01 authorises no live inference: whatever the provider class, host or claimed kind, a response is SIMULATED.
        inference: {
          mode: receivedResponse ? ('SIMULATED' as const) : ('NONE' as const),
          liveInference: false as const,
          providerCalls,
          notice: receivedResponse
            ? 'Simulated execution: this is not evidence of live AI inference.'
            : 'No provider response was received for this run.',
        },
        provider: {
          name: claimed.name,
          claimedKind: claimed.kind,
          modelRequested: model,
          modelResolved,
          responseId,
          store: false as const,
        },
        provenance: {
          claimedProvider: claimed.name,
          configuredEndpointHost: claimed.host,
          responseObserved: receivedResponse,
          executionMode: 'SIMULATED' as const,
          transportAttested: false as const,
          note: "The claimed provider, kind and host are the provider's own statements and are not trusted. No transport identity is accepted as proof of live execution in AI-01.",
        },
        revisions: {
          record: RESULT_SCHEMA_REVISION,
          prompt: PROMPT_REVISION,
          outputSchema: OUTPUT_SCHEMA_REVISION,
          validationRules: VALIDATION_RULES_REVISION,
          manifest: MANIFEST_REVISION,
          parser: manifestVisible ? manifest.parserRevisions : [],
          pricing: pricing.label,
        },
        evidenceSnapshotFingerprint: manifestVisible
          ? projectionFingerprint(snapshot, manifest.fingerprint)
          : null,
        input: {
          manifestFingerprint: manifestVisible ? manifest.fingerprint : null,
          truncated: manifest.truncated,
          itemCount: manifest.items.length,
          estimatedInputTokens,
          manifest: manifestVisible ? (manifest as InputManifest) : null,
        },
        insufficiency: null,
        blocked: null,
        failure: null,
        approvedChecks: [] as readonly ApprovedCheck[],
        untrustedRationales: [] as readonly UntrustedRationale[],
        applicationLimitations: [
          'AI output is advisory and unconfirmed; it is not an engineer decision, an RCA conclusion or an official PASS/FAIL.',
          ...(manifest.truncated
            ? [
                'Some evidence was omitted or shortened to fit the input limits; the analysis covers the prepared subset only.',
              ]
            : []),
          ...(!cost.complete
            ? [
                'The cost of this execution is not fully known; see cost.unknownExposureUsd and cost.estimatedExposureUsd.',
              ]
            : []),
          'Simulated execution: this is not evidence of live AI inference.',
          'Token and cost figures before the call are estimates, not exact billing; the budget check is not a guarantee.',
        ],
        usage: { ...ledger.usage(), attempts, complete: cost.complete },
        cost,
        latencyMs: Math.max(0, Math.round(clock.monotonicMs() - startedMonotonic)),
        syntheticDataDeclared: request.syntheticDataDeclared,
      };
    };
    const unvalidated = {
      validationStatus: 'NOT_VALIDATED' as const,
      output: null,
      rejectedOutput: null,
      validation: null,
      resolvedCitations: [] as const,
    };

    const blocked = (
      reason: BlockReason,
      detail: string,
      hits: readonly SensitiveHit[] = [],
    ): AnalysisRecord => ({
      ...common('BLOCKED'),
      ...unvalidated,
      blocked: { reason, detail, hits },
    });

    // ---- pre-flight: nothing below can send data to a provider ---------------------------------------------------------
    if (early !== null) return blocked(early.reason, early.detail);
    if (request.syntheticDataDeclared !== true)
      return blocked(
        'SYNTHETIC_DECLARATION_MISSING',
        'The caller must declare that the evidence is synthetic.',
      );

    const unresolved = unresolvedUnknown.get(snapshot.batchId);
    const intent = request.intent ?? { kind: 'NEW' as const };
    if (intent.kind === 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME') {
      if (unresolved === undefined || unresolved !== intent.previousAnalysisId)
        return blocked(
          'RE_EXECUTION_NOT_APPLICABLE',
          'The named run is not an unresolved unknown outcome for this batch.',
        );
    } else if (unresolved !== undefined) {
      return blocked(
        'UNKNOWN_OUTCOME_UNRESOLVED',
        `An earlier execution for this batch (${unresolved}) has an unknown provider outcome and may have been processed and billed. Start a new execution only with an explicit re-execution intent.`,
      );
    }

    // Screening: the original strings (before sanitising, truncating or serialising), then the exact provider-bound request.
    const requestScreening = screenProviderRequest(prompt.instructions, prompt.input);
    const hits = mergeHits(prepared.screening.hits, requestScreening.hits);
    if (hits.length > 0)
      return blocked(
        'SENSITIVE_CONTENT_BLOCKED',
        'The prepared evidence matched a sensitive-content pattern; nothing was sent and the content is not recorded.',
        hits,
      );
    manifestVisible = true;

    const sufficiency = assessSufficiency(manifest);
    if (!sufficiency.sufficient)
      return {
        ...common('INSUFFICIENT_EVIDENCE'),
        ...unvalidated,
        insufficiency: {
          source: 'PRE_CHECK',
          missingCategories: sufficiency.missingCategories,
          detail: sufficiency.detail,
        },
      };

    if (estimatedInputTokens > limits.maxInputTokens)
      return blocked(
        'INPUT_TOKEN_BUDGET_EXCEEDED',
        `The estimated input of ${estimatedInputTokens} tokens exceeds the limit of ${limits.maxInputTokens}.`,
      );
    const worstCase = costOf(estimatedInputTokens, limits.maxOutputTokens, pricing);
    // A non-finite figure can never pass a comparison: it is refused rather than allowed through.
    if (!Number.isFinite(worstCase) || worstCase > limits.maxCostUsd)
      return blocked(
        'COST_BUDGET_EXCEEDED',
        `The worst-case cost of ${worstCase} USD exceeds the limit of ${limits.maxCostUsd} USD.`,
      );

    // ---- provider call: retries only after a request known NOT to have been processed ---------------------------------------
    const deadlineAt = startedMonotonic + deadlineMs;
    const external = request.signal;
    let result: ProviderResult | null = null;
    let lastError: ProviderError | null = null;
    let stoppedBy: RetryStoppedBy | null = null;
    let reportedRetryAfterMs: number | null = null;
    let categoryOverride: FailureCategory | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const remaining = deadlineAt - clock.monotonicMs();
      if (external?.aborted === true) {
        lastError = new ProviderError(
          'CALLER_CANCELLED',
          'DEFINITE_NOT_PROCESSED',
          'The caller cancelled before the call started.',
          { cancellationOrigin: 'CALLER' },
        );
        stoppedBy = 'CANCELLED';
        break;
      }
      if (remaining <= 0) {
        lastError = new ProviderError(
          'DEADLINE_EXCEEDED',
          'DEFINITE_NOT_PROCESSED',
          'The execution deadline passed before the call started.',
          { cancellationOrigin: 'EXECUTION_DEADLINE' },
        );
        stoppedBy = 'DEADLINE';
        break;
      }
      attempts = attempt;
      providerCalls += 1;
      const controller = new AbortController();
      const onExternalAbort = () => controller.abort(new CancellationReason('CALLER'));
      external?.addEventListener('abort', onExternalAbort, { once: true });
      const timerOrigin: CancellationOrigin =
        attemptTimeoutMs <= remaining ? 'ATTEMPT_TIMEOUT' : 'EXECUTION_DEADLINE';
      const timer = setTimeout(
        () => controller.abort(new CancellationReason(timerOrigin)),
        Math.min(attemptTimeoutMs, remaining),
      );
      try {
        result = await analyzeFn.call(
          provider,
          {
            model,
            instructions: prompt.instructions,
            input: prompt.input,
            outputSchema: { name: OUTPUT_SCHEMA_NAME, schema: OUTPUT_JSON_SCHEMA },
            maxOutputTokens: limits.maxOutputTokens,
          },
          controller.signal,
        );
        lastError = null;
        break;
      } catch (error) {
        const failure =
          error instanceof ProviderError
            ? error
            : controller.signal.aborted
              ? (() => {
                  const origin = cancellationOriginOf(controller.signal);
                  return new ProviderError(
                    categoryForCancellation(origin),
                    'UNKNOWN',
                    'The call was cancelled before a response arrived.',
                    { cancellationOrigin: origin },
                  );
                })()
              : new ProviderError('INTERNAL', 'UNKNOWN', 'The provider call failed unexpectedly.');
        lastError = failure;
        if (failure.certainty !== 'DEFINITE_NOT_PROCESSED') ledger.recordUnknownAttempt();
        if (!failure.retryable) {
          stoppedBy =
            failure.certainty === 'DEFINITE_NOT_PROCESSED' ? 'NOT_RETRYABLE' : 'UNKNOWN_OUTCOME';
          break;
        }
        if (attempt >= maxAttempts) {
          stoppedBy = 'ATTEMPTS_EXHAUSTED';
          break;
        }
        if (!ledger.canAffordAnotherAttempt()) {
          stoppedBy = 'BUDGET';
          break;
        }
        const own = Math.min(
          backoff.maxMs,
          backoff.baseMs * 2 ** (attempt - 1) * (0.5 + clock.random() / 2),
        );
        const retryAfter = failure.options.retryAfterMs;
        // A provider's Retry-After is a minimum: it is never shortened. If it does not fit the deadline, stop instead.
        const wait = Math.max(own, retryAfter ?? 0);
        const left = deadlineAt - clock.monotonicMs();
        if (wait >= left) {
          if (retryAfter !== undefined && retryAfter >= left) {
            stoppedBy = 'RETRY_AFTER_EXCEEDS_DEADLINE';
            categoryOverride = 'RETRY_AFTER_EXCEEDS_DEADLINE';
            reportedRetryAfterMs = retryAfter;
          } else stoppedBy = 'DEADLINE';
          break;
        }
        try {
          await clock.sleep(wait, external ?? new AbortController().signal);
        } catch {
          lastError = new ProviderError(
            'CALLER_CANCELLED',
            'DEFINITE_NOT_PROCESSED',
            'The caller cancelled while waiting to retry.',
            { cancellationOrigin: 'CALLER' },
          );
          stoppedBy = 'CANCELLED';
          break;
        }
      } finally {
        clearTimeout(timer);
        external?.removeEventListener('abort', onExternalAbort);
      }
    }

    const failed = (
      category: FailureCategory,
      certainty: ProviderOutcomeCertainty,
      detail: string,
      extra: { httpStatus?: number | null; origin?: CancellationOrigin | null } = {},
    ): AnalysisRecord => {
      if (certainty === 'UNKNOWN') unresolvedUnknown.set(snapshot.batchId, analysisId);
      return {
        ...common('FAILED'),
        ...unvalidated,
        failure: {
          category,
          certainty,
          detail,
          httpStatus: extra.httpStatus ?? null,
          cancellationOrigin: extra.origin ?? null,
          retryAfterMs: reportedRetryAfterMs,
          retryStoppedBy: stoppedBy,
        },
      };
    };

    if (result === null) {
      const e = lastError as ProviderError | null;
      if (e === null) return failed('INTERNAL', 'UNKNOWN', 'The execution ended without a result.');
      return failed(categoryOverride ?? e.category, e.certainty, e.message, {
        httpStatus: e.options.httpStatus ?? null,
        origin: e.options.cancellationOrigin ?? null,
      });
    }

    receivedResponse = true;
    // Provider-controlled strings are accepted only as opaque tokens; anything else is dropped, never recorded.
    modelResolved =
      result.modelResolved !== null && SAFE_RESPONSE_ID.test(result.modelResolved)
        ? result.modelResolved
        : null;
    responseId =
      result.responseId !== null && SAFE_RESPONSE_ID.test(result.responseId)
        ? result.responseId
        : null;
    // A deliberate re-execution that obtained a response resolves the earlier unknown outcome; a failed or blocked one never does.
    if (intent.kind === 'RE_EXECUTE_AFTER_UNKNOWN_OUTCOME')
      unresolvedUnknown.delete(snapshot.batchId);
    ledger.recordResponse(result.usage);

    if (result.kind === 'REFUSED')
      return failed('PROVIDER_REFUSAL', 'PROCESSED', 'The model declined to answer.');
    if (result.kind === 'INCOMPLETE')
      return failed(
        'OUTPUT_INCOMPLETE',
        'PROCESSED',
        `The response was incomplete (${result.reason ?? 'unknown reason'}); it was not parsed.`,
      );

    const checked = validateModelText(result.outputText, manifest);
    const status = checked.validation.status;
    if (status === 'REJECTED' || checked.output === null) {
      // Rejected material is isolated: no parsed structure, no citations, and withheld entirely when it carries a secret.
      const withhold = checked.sensitive || screenSensitiveContent([result.outputText]).blocked;
      const rejectedOutput: RejectedOutput = {
        untrusted: true,
        // No digest or length of withheld material: a hash of a short secret would let a reader confirm a guess.
        sha256: withhold
          ? null
          : createHash('sha256').update(result.outputText, 'utf8').digest('hex'),
        length: withhold ? null : result.outputText.length,
        untrustedText: withhold ? null : result.outputText.slice(0, REJECTED_TEXT_MAX),
        withheld: withhold ? 'SENSITIVE_CONTENT' : null,
      };
      return {
        ...common('COMPLETED'),
        validationStatus: 'REJECTED',
        output: null,
        rejectedOutput,
        validation: checked.validation,
        resolvedCitations: [],
      };
    }
    const cited = new Set<string>();
    checked.output.observations.forEach((o) => o.evidenceKeys.forEach((k) => cited.add(k)));
    checked.output.hypotheses.forEach((h) =>
      [...h.supportingKeys, ...h.contradictingKeys].forEach((k) => cited.add(k)),
    );
    const resolvedCitations: ResolvedCitation[] = manifest.items
      .filter((i) => cited.has(i.key))
      .map((i) => ({
        key: i.key,
        kind: i.kind,
        evidenceClass: i.evidenceClass,
        refs: i.refs,
        lines: i.lines,
      }));
    // Every field of an approved check is SDRIS-owned (the catalog) or a validated identifier. The model's words about a check are
    // kept apart, marked untrusted, and never copied into the approved action.
    const approvedChecks: ApprovedCheck[] = checked.output.suggestedChecks.map((c) => {
      const action = actionById(c.actionId);
      return {
        actionId: c.actionId,
        safety: 'READ_ONLY',
        label: action?.summary ?? '',
        purpose: action?.purpose ?? '',
        target: c.target === '' ? null : c.target,
        hypothesisIndexes: c.hypothesisIndexes,
        executable: false,
        autoExecuted: false,
      };
    });
    const untrustedRationales: UntrustedRationale[] = checked.output.suggestedChecks.map(
      (c, index) => ({
        checkIndex: index,
        untrusted: true,
        text: c.purpose,
      }),
    );
    const insufficient = checked.output.outcome === 'INSUFFICIENT_EVIDENCE';
    return {
      ...common(insufficient ? 'INSUFFICIENT_EVIDENCE' : 'COMPLETED'),
      validationStatus: status,
      output: checked.output,
      rejectedOutput: null,
      validation: checked.validation,
      resolvedCitations,
      approvedChecks,
      untrustedRationales,
      insufficiency: insufficient
        ? {
            source: 'MODEL',
            missingCategories: [],
            detail: 'The model reported that the evidence does not support an analysis.',
          }
        : null,
    };
  }

  /** The final net: every serialised field of a finished record is screened once more before it leaves the runner. */
  async function executeSealed(
    snapshot: EvidenceSnapshot,
    request: RunRequest,
    analysisId: string,
    early: { reason: BlockReason; detail: string } | null,
  ): Promise<AnalysisRecord> {
    const record = await execute(snapshot, request, analysisId, early);
    // No early-return path skips this screen: a blocked record is screened like every other one.
    const net = screenSensitiveContent([JSON.stringify(record), ...jsonStringLeaves(record)]);
    return net.blocked ? withheldRecord(record) : record;
  }

  const cacheable = (record: AnalysisRecord): boolean =>
    record.status !== 'BLOCKED' &&
    !(record.status === 'FAILED' && record.failure?.certainty === 'DEFINITE_NOT_PROCESSED');

  return {
    async run(rawSnapshot, rawRequest) {
      // Both caller-owned inputs are captured ONCE, before any injectable code can run: the snapshot becomes an owned, validated,
      // frozen copy and the request an owned, frozen copy. One batch identity is then used from admission to cleanup.
      const request = captureRequest(rawRequest);
      const snapshot = validateEvidenceSnapshot(rawSnapshot);
      const analysisId = request.analysisId ?? newId();
      if (!UUID.test(analysisId))
        return executeSealed(snapshot, request, newId(), {
          reason: 'INVALID_REQUEST',
          detail: 'analysisId must be a UUID.',
        });
      const key = request.idempotencyKey;

      /** One active analysis per batch, whatever the idempotency key (none, or a different one). Claimed synchronously. */
      const exclusive = (): Promise<AnalysisRecord> => {
        const active = activeBatches.get(snapshot.batchId);
        if (active !== undefined)
          return executeSealed(snapshot, request, analysisId, {
            reason: 'ANALYSIS_ALREADY_IN_PROGRESS',
            detail: `Analysis ${active} for this batch is still running. Wait for it to finish; a different idempotency key does not start a second one.`,
          });
        // Capacity is RESERVED here, synchronously, before any asynchronous work: every active execution may end as an unresolved
        // unknown outcome, so active runs count against the same bound. A batch that already holds an entry adds nothing.
        if (!unresolvedUnknown.has(snapshot.batchId)) {
          let occupied = unresolvedUnknown.size;
          for (const batch of activeBatches.keys())
            if (!unresolvedUnknown.has(batch)) occupied += 1;
          if (occupied >= UNRESOLVED_MAX)
            return executeSealed(snapshot, request, analysisId, {
              reason: 'UNKNOWN_OUTCOME_TRACKING_FULL',
              detail:
                'The in-memory capacity for active executions and unresolved unknown outcomes is reserved or full. No new execution is started (restart-safe tracking needs AI-02 persistence).',
            });
        }
        activeBatches.set(snapshot.batchId, analysisId);
        return executeSealed(snapshot, request, analysisId, null).finally(() => {
          if (activeBatches.get(snapshot.batchId) === analysisId)
            activeBatches.delete(snapshot.batchId);
        });
      };
      if (key === undefined) return exclusive();

      const fingerprint = sha256Hex(
        canonicalJson({ s: fingerprintSnapshot(snapshot), d: request.syntheticDataDeclared }),
      );
      const conflict = () =>
        executeSealed(snapshot, request, analysisId, {
          reason: 'IDEMPOTENCY_KEY_CONFLICT',
          detail: 'The idempotency key was already used with different input.',
        });
      // Replay protection is never silently lost: when the table of remembered results is full, a NEW key is refused (nothing is evicted).
      // In-flight keys count too: each may become a stored result, so the slot is reserved at admission.
      if (
        !completed.has(key) &&
        !inFlight.has(key) &&
        completed.size + inFlight.size >= COMPLETED_CACHE_MAX
      )
        return executeSealed(snapshot, request, analysisId, {
          reason: 'IDEMPOTENCY_CAPACITY_REACHED',
          detail:
            'The in-memory idempotency table is full. No new keyed execution is started (restart-safe idempotency needs AI-02 persistence).',
        });
      // Callers always receive their own deep copy: mutating a returned record can never change a stored or shared result.
      const done = completed.get(key);
      if (done !== undefined)
        return done.fingerprint === fingerprint ? deepCopy(done.record) : conflict();
      const running = inFlight.get(key);
      if (running !== undefined)
        return running.fingerprint === fingerprint ? running.promise.then(deepCopy) : conflict();

      // The key is reserved (and counted) BEFORE `exclusive()` can reach provider code, so a provider that re-enters `run`
      // synchronously sees this key in flight: it cannot start a second run for it, nor exceed the keyed capacity.
      let resolveRun: (record: AnalysisRecord) => void = () => undefined;
      let rejectRun: (error: unknown) => void = () => undefined;
      const promise = new Promise<AnalysisRecord>((resolve, reject) => {
        resolveRun = resolve;
        rejectRun = reject;
      });
      inFlight.set(key, { fingerprint, promise });
      const settle = (record: AnalysisRecord) => {
        inFlight.delete(key);
        // The stored master is a frozen copy that no caller ever holds. An unknown outcome IS remembered: the same key returns it
        // and never executes again. Only results in which nothing was processed (blocked, or definitely not processed) are forgotten.
        const master = deepFreeze(deepCopy(record));
        if (cacheable(master)) completed.set(key, { fingerprint, record: master });
        resolveRun(master);
      };
      const fail = (error: unknown) => {
        inFlight.delete(key);
        rejectRun(error);
      };
      try {
        exclusive().then(settle, fail);
      } catch (error) {
        fail(error);
      }
      return promise.then(deepCopy);
    },
  };
}

/** Convenience for a single awaited run with no idempotency memory. */
export function runAnalysis(
  snapshot: EvidenceSnapshot,
  request: RunRequest,
  config: AnalysisRunnerConfig,
): Promise<AnalysisRecord> {
  return createAnalysisRunner(config).run(snapshot, { ...request, idempotencyKey: undefined });
}
