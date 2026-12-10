import { createHash } from 'node:crypto';
import { newEntityId } from '@sdris/shared-kernel';
import { canonicalJson, sha256Hex } from '../domain/canonical';
import { CostLedger, costOf, type AnalysisPricing } from '../domain/cost';
import type { EvidenceSnapshot } from '../domain/evidence-snapshot';
import {
  assessSufficiency,
  fingerprintSnapshot,
  prepareInput,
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
} from '../domain/provider-types';
import type {
  AnalysisRecord,
  BlockReason,
  FailureCategory,
  RejectedOutput,
  ResolvedCitation,
  RetryStoppedBy,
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
import {
  ProviderError,
  type AIAnalysisProvider,
  type ProviderOutcomeCertainty,
  type ProviderResult,
} from './provider-port';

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
  /** At most 3 (hard ceiling). Only a request known not to have been processed is ever attempted again. */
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
   * No exactly-once guarantee: idempotency and the unknown-outcome guard live in memory only.
   */
  run(snapshot: EvidenceSnapshot, request: RunRequest): Promise<AnalysisRecord>;
}

const HARD_MAX_ATTEMPTS = 3;
const REJECTED_TEXT_MAX = 8_000;
const COMPLETED_CACHE_MAX = 100;
const UNRESOLVED_MAX = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

const validPricing = (p: AnalysisPricing): boolean =>
  Number.isFinite(p.inputUsdPerMTok) &&
  p.inputUsdPerMTok >= 0 &&
  Number.isFinite(p.outputUsdPerMTok) &&
  p.outputUsdPerMTok >= 0 &&
  p.label.trim() !== '';

function boundedSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value as K);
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

export function createAnalysisRunner(config: AnalysisRunnerConfig): AnalysisRunner {
  const limits: AnalysisLimits = { ...DEFAULT_ANALYSIS_LIMITS, ...config.limits };
  const clock = config.clock ?? defaultClock;
  const deadlineMs = config.deadlineMs ?? 240_000;
  const attemptTimeoutMs = config.attemptTimeoutMs ?? 120_000;
  const maxAttempts = Math.min(Math.max(1, config.maxAttempts ?? 2), HARD_MAX_ATTEMPTS);
  const backoff = config.backoff ?? { baseMs: 1_000, maxMs: 30_000 };
  const newId = config.newAnalysisId ?? (() => newEntityId<'AIAnalysisRun'>());
  const inFlight = new Map<string, { fingerprint: string; promise: Promise<AnalysisRecord> }>();
  const completed = new Map<string, { fingerprint: string; record: AnalysisRecord }>();
  /** batchId -> the run whose outcome is unknown and has not been deliberately re-executed. */
  const unresolvedUnknown = new Map<string, string>();

  async function execute(
    snapshot: EvidenceSnapshot,
    request: RunRequest,
    analysisId: string,
    early: { reason: BlockReason; detail: string } | null,
  ): Promise<AnalysisRecord> {
    const startedMonotonic = clock.monotonicMs();
    const snapshotFingerprint = fingerprintSnapshot(snapshot);
    const prepared = prepareInput(snapshot, limits);
    const manifest = prepared.manifest;
    const prompt = buildPrompt(manifest);
    const estimatedInputTokens = estimateTokens(prompt.instructions.length + prompt.input.length);
    const provider = config.provider;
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
    /** The manifest text is carried in a record only after it has passed screening. */
    let manifestVisible = false;

    const common = (status: AnalysisRecord['status']) => {
      const real = provider.kind === 'REAL';
      const cost = ledger.cost();
      return {
        schemaVersion: RESULT_SCHEMA_REVISION,
        analysisId,
        batchId: snapshot.batchId,
        createdAt: clock.now().toISOString(),
        status,
        advisory: true as const,
        inference: {
          mode: receivedResponse
            ? real
              ? ('LIVE_PROVIDER' as const)
              : ('DETERMINISTIC_TEST' as const)
            : ('NONE' as const),
          liveInference: real && receivedResponse,
          providerCalls,
          notice: real
            ? receivedResponse
              ? 'A real provider returned a response for this run.'
              : 'No provider response was received for this run.'
            : 'Deterministic test provider: not evidence of live inference.',
        },
        provider: {
          name: provider.name,
          kind: provider.kind,
          modelRequested: config.model,
          modelResolved,
          responseId,
          store: false as const,
        },
        revisions: {
          record: RESULT_SCHEMA_REVISION,
          prompt: PROMPT_REVISION,
          outputSchema: OUTPUT_SCHEMA_REVISION,
          validationRules: VALIDATION_RULES_REVISION,
          manifest: MANIFEST_REVISION,
          parser: manifest.parserRevisions,
          pricing: config.pricing.label,
        },
        evidenceSnapshotFingerprint: snapshotFingerprint,
        input: {
          manifestFingerprint: manifest.fingerprint,
          truncated: manifest.truncated,
          itemCount: manifest.items.length,
          estimatedInputTokens,
          manifest: manifestVisible ? (manifest as InputManifest) : null,
        },
        insufficiency: null,
        blocked: null,
        failure: null,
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
          ...(provider.kind === 'DETERMINISTIC_TEST'
            ? [
                'Produced by a deterministic test provider; this is not evidence of live AI inference.',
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
    if (config.model.trim() === '' || !validPricing(config.pricing))
      return blocked(
        'INVALID_CONFIGURATION',
        'A model id and valid prices are required; no default is assumed.',
      );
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
    const worstCase = costOf(estimatedInputTokens, limits.maxOutputTokens, config.pricing);
    if (worstCase > limits.maxCostUsd)
      return blocked(
        'COST_BUDGET_EXCEEDED',
        `The worst-case cost of ${worstCase} USD exceeds the limit of ${limits.maxCostUsd} USD.`,
      );

    // ---- provider call: retries only after a request known NOT to have been processed ---------------------------------------
    unresolvedUnknown.delete(snapshot.batchId); // an explicit re-execution is now actually proceeding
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
      if (certainty === 'UNKNOWN')
        boundedSet(unresolvedUnknown, snapshot.batchId, analysisId, UNRESOLVED_MAX);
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
    modelResolved = result.modelResolved;
    responseId = result.responseId;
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
      const sensitive = screenSensitiveContent([result.outputText]).blocked;
      const rejectedOutput: RejectedOutput = {
        untrusted: true,
        sha256: createHash('sha256').update(result.outputText, 'utf8').digest('hex'),
        length: result.outputText.length,
        untrustedText: sensitive ? null : result.outputText.slice(0, REJECTED_TEXT_MAX),
        withheld: sensitive ? 'SENSITIVE_CONTENT' : null,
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
    const insufficient = checked.output.outcome === 'INSUFFICIENT_EVIDENCE';
    return {
      ...common(insufficient ? 'INSUFFICIENT_EVIDENCE' : 'COMPLETED'),
      validationStatus: status,
      output: checked.output,
      rejectedOutput: null,
      validation: checked.validation,
      resolvedCitations,
      insufficiency: insufficient
        ? {
            source: 'MODEL',
            missingCategories: [],
            detail: 'The model reported that the evidence does not support an analysis.',
          }
        : null,
    };
  }

  const cacheable = (record: AnalysisRecord): boolean =>
    record.status !== 'BLOCKED' &&
    !(record.status === 'FAILED' && record.failure?.certainty === 'DEFINITE_NOT_PROCESSED');

  return {
    async run(rawSnapshot, request) {
      const snapshot = validateEvidenceSnapshot(rawSnapshot);
      const analysisId = request.analysisId ?? newId();
      if (!UUID.test(analysisId))
        return execute(snapshot, request, newId(), {
          reason: 'INVALID_REQUEST',
          detail: 'analysisId must be a UUID.',
        });
      const key = request.idempotencyKey;
      if (key === undefined) return execute(snapshot, request, analysisId, null);

      const fingerprint = sha256Hex(
        canonicalJson({ s: fingerprintSnapshot(snapshot), d: request.syntheticDataDeclared }),
      );
      const conflict = () =>
        execute(snapshot, request, analysisId, {
          reason: 'IDEMPOTENCY_KEY_CONFLICT',
          detail: 'The idempotency key was already used with different input.',
        });
      const done = completed.get(key);
      if (done !== undefined) return done.fingerprint === fingerprint ? done.record : conflict();
      const running = inFlight.get(key);
      if (running !== undefined)
        return running.fingerprint === fingerprint ? running.promise : conflict();

      const promise = execute(snapshot, request, analysisId, null).then(
        (record) => {
          inFlight.delete(key);
          // An unknown outcome IS remembered: the same key returns it and never executes again. Only results in which nothing was
          // processed (blocked, or definitely not processed) are forgotten, because repeating them cannot duplicate an inference.
          if (cacheable(record))
            boundedSet(completed, key, { fingerprint, record }, COMPLETED_CACHE_MAX);
          return record;
        },
        (error: unknown) => {
          inFlight.delete(key);
          throw error;
        },
      );
      inFlight.set(key, { fingerprint, promise });
      return promise;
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
