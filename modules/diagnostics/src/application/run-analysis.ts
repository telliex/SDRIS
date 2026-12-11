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
import { isRealTransportAttested } from '../domain/provenance';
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
  readonly code: 'MISSING' | 'NOT_FINITE' | 'NOT_AN_INTEGER' | 'OUT_OF_RANGE' | 'INVALID_FORMAT';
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

/** Explicit bounds for every budget, price, retry count, deadline and timeout. NaN, Infinity, zero and negative values are refused. */
function validateRunnerConfig(config: AnalysisRunnerConfig, limits: AnalysisLimits): void {
  const issues: ConfigIssue[] = [];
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
  if (typeof config.model !== 'string' || !MODEL_ID.test(config.model))
    issues.push({ field: 'model', code: 'INVALID_FORMAT' });
  number('pricing.inputUsdPerMTok', config.pricing?.inputUsdPerMTok, 0, 1_000, false);
  number('pricing.outputUsdPerMTok', config.pricing?.outputUsdPerMTok, 0, 1_000, false);
  if (
    typeof config.pricing?.label !== 'string' ||
    config.pricing.label.trim() === '' ||
    config.pricing.label.length > 64
  )
    issues.push({ field: 'pricing.label', code: 'INVALID_FORMAT' });
  number('limits.maxItems', limits.maxItems, 1, 500, true);
  number('limits.maxItemChars', limits.maxItemChars, 20, 4_000, true);
  number('limits.maxAttributeChars', limits.maxAttributeChars, 10, 2_000, true);
  number('limits.maxInputTokens', limits.maxInputTokens, 1, 2_000_000, true);
  number('limits.maxOutputTokens', limits.maxOutputTokens, 16, 128_000, true);
  number('limits.maxCostUsd', limits.maxCostUsd, 0, 1_000, false, true);
  number('deadlineMs', config.deadlineMs ?? 240_000, 1, 3_600_000, true);
  number('attemptTimeoutMs', config.attemptTimeoutMs ?? 120_000, 1, 3_600_000, true);
  number('maxAttempts', config.maxAttempts ?? 2, 1, HARD_MAX_ATTEMPTS, true);
  const backoff = config.backoff ?? { baseMs: 1_000, maxMs: 30_000 };
  number('backoff.baseMs', backoff.baseMs, 0, 600_000, true);
  number('backoff.maxMs', backoff.maxMs, 0, 3_600_000, true);
  if (
    typeof backoff.baseMs === 'number' &&
    typeof backoff.maxMs === 'number' &&
    backoff.maxMs < backoff.baseMs
  )
    issues.push({ field: 'backoff.maxMs', code: 'OUT_OF_RANGE' });
  if (typeof config.provider?.analyze !== 'function')
    issues.push({ field: 'provider', code: 'MISSING' });
  else {
    const p = config.provider as { name?: unknown; kind?: unknown; endpointHost?: unknown };
    if (typeof p.name !== 'string' || !PROVIDER_NAME.test(p.name))
      issues.push({ field: 'provider.name', code: 'INVALID_FORMAT' });
    if (p.kind !== 'REAL' && p.kind !== 'DETERMINISTIC_TEST')
      issues.push({ field: 'provider.kind', code: 'INVALID_FORMAT' });
    if (
      p.endpointHost !== undefined &&
      (typeof p.endpointHost !== 'string' || !HOST_NAME.test(p.endpointHost))
    )
      issues.push({ field: 'provider.endpointHost', code: 'INVALID_FORMAT' });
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
  return {
    schemaVersion: RESULT_SCHEMA_REVISION,
    analysisId: record.analysisId,
    batchId: record.batchId,
    createdAt: record.createdAt,
    status: 'FAILED',
    advisory: true,
    authority: record.authority,
    inference: {
      mode: record.inference.mode,
      liveInference: record.inference.liveInference,
      providerCalls: record.inference.providerCalls,
      notice: 'The record was withheld by the final serialisation screen.',
    },
    provider: {
      name: 'withheld',
      claimedKind: record.provider.claimedKind,
      modelRequested: record.provider.modelRequested,
      modelResolved: null,
      responseId: null,
      store: false,
    },
    provenance: {
      claimedProvider: 'withheld',
      configuredEndpointHost: null,
      responseObserved: record.provenance.responseObserved,
      executionMode: record.provenance.executionMode,
      transportAttested: record.provenance.transportAttested,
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
      truncated: record.input.truncated,
      itemCount: record.input.itemCount,
      estimatedInputTokens: record.input.estimatedInputTokens,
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
    usage: record.usage,
    cost: { ...record.cost, pricingLabel: 'withheld' },
    latencyMs: record.latencyMs,
    syntheticDataDeclared: record.syntheticDataDeclared,
    validationStatus: 'NOT_VALIDATED',
    output: null,
    rejectedOutput: null,
    validation: null,
    resolvedCitations: [],
  };
}

export function createAnalysisRunner(config: AnalysisRunnerConfig): AnalysisRunner {
  const limits: AnalysisLimits = { ...DEFAULT_ANALYSIS_LIMITS, ...config.limits };
  validateRunnerConfig(config, limits);
  /** What the provider said about itself, captured ONCE: a later change to the provider object cannot alter a record. */
  const claimed = {
    name: config.provider.name,
    kind: config.provider.kind,
    host: ((config.provider as { endpointHost?: string }).endpointHost ?? null) as string | null,
  };
  const clock = config.clock ?? defaultClock;
  const deadlineMs = config.deadlineMs ?? 240_000;
  const attemptTimeoutMs = config.attemptTimeoutMs ?? 120_000;
  const maxAttempts = config.maxAttempts ?? 2;
  const backoff = config.backoff ?? { baseMs: 1_000, maxMs: 30_000 };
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
    const provider = config.provider;
    const attested = isRealTransportAttested(provider);
    const ledger = new CostLedger(
      config.pricing,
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
        inference: {
          mode: receivedResponse
            ? attested
              ? ('LIVE_PROVIDER' as const)
              : ('SIMULATED' as const)
            : ('NONE' as const),
          liveInference: attested && receivedResponse,
          providerCalls,
          notice: attested
            ? receivedResponse
              ? 'The production adapter attested an unmodified transport and a response was received. This is an adapter assertion, not cryptographic proof.'
              : 'No provider response was received for this run.'
            : 'Simulated or unattested provider: not evidence of live inference.',
        },
        provider: {
          name: claimed.name,
          claimedKind: claimed.kind,
          modelRequested: config.model,
          modelResolved,
          responseId,
          store: false as const,
        },
        provenance: {
          claimedProvider: claimed.name,
          configuredEndpointHost: claimed.host,
          responseObserved: receivedResponse,
          executionMode: attested ? ('REAL_ATTESTED_TRANSPORT' as const) : ('SIMULATED' as const),
          transportAttested: attested,
          note: attested
            ? 'The adapter built its own transport for the default endpoint with no overridden fetch or endpoint. A patched global fetch or a hostile network path is outside what this can detect.'
            : 'The provider is not attested by the production adapter (a test double, an injected fetch or transport, an overridden endpoint, or a custom provider). Its declared kind is not trusted.',
        },
        revisions: {
          record: RESULT_SCHEMA_REVISION,
          prompt: PROMPT_REVISION,
          outputSchema: OUTPUT_SCHEMA_REVISION,
          validationRules: VALIDATION_RULES_REVISION,
          manifest: MANIFEST_REVISION,
          parser: manifestVisible ? manifest.parserRevisions : [],
          pricing: config.pricing.label,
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
                'The cost of this execution is not fully known; see cost.unknownExposureUsd and cost.maxPossibleUsd.',
              ]
            : []),
          ...(!attested
            ? [
                'Produced by a simulated or unattested provider; this is not evidence of live AI inference.',
              ]
            : []),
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

    if (unresolvedUnknown.size >= UNRESOLVED_MAX && !unresolvedUnknown.has(snapshot.batchId))
      return blocked(
        'UNKNOWN_OUTCOME_TRACKING_FULL',
        'The in-memory record of unresolved unknown outcomes is full. No new execution is started: an unknown outcome could no longer be remembered (restart-safe tracking needs AI-02 persistence).',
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
    const worstCase = costOf(estimatedInputTokens, limits.maxOutputTokens, config.pricing);
    if (worstCase > limits.maxCostUsd)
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
        result = await provider.analyze(
          {
            model: config.model,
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
        sha256: createHash('sha256').update(result.outputText, 'utf8').digest('hex'),
        length: result.outputText.length,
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
    if (record.blocked?.reason === 'SENSITIVE_CONTENT_BLOCKED') return record;
    const net = screenSensitiveContent([JSON.stringify(record), ...jsonStringLeaves(record)]);
    return net.blocked ? withheldRecord(record) : record;
  }

  const cacheable = (record: AnalysisRecord): boolean =>
    record.status !== 'BLOCKED' &&
    !(record.status === 'FAILED' && record.failure?.certainty === 'DEFINITE_NOT_PROCESSED');

  return {
    async run(rawSnapshot, request) {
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
      if (!completed.has(key) && !inFlight.has(key) && completed.size >= COMPLETED_CACHE_MAX)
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

      const promise = exclusive().then(
        (record) => {
          inFlight.delete(key);
          // The stored master is a frozen copy that no caller ever holds. An unknown outcome IS remembered: the same key returns it
          // and never executes again. Only results in which nothing was processed (blocked, or definitely not processed) are forgotten.
          const master = deepFreeze(deepCopy(record));
          if (cacheable(master)) completed.set(key, { fingerprint, record: master });
          return master;
        },
        (error: unknown) => {
          inFlight.delete(key);
          throw error;
        },
      );
      inFlight.set(key, { fingerprint, promise });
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
