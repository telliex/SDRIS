import { newEntityId } from '@sdris/shared-kernel';
import { canonicalJson, sha256Hex } from '../domain/canonical';
import type { EvidenceSnapshot } from '../domain/evidence-snapshot';
import {
  assessSufficiency,
  buildInputManifest,
  fingerprintSnapshot,
} from '../domain/input-manifest';
import { DEFAULT_ANALYSIS_LIMITS, estimateTokens, type AnalysisLimits } from '../domain/limits';
import { OUTPUT_JSON_SCHEMA, OUTPUT_SCHEMA_NAME } from '../domain/output';
import { buildPrompt } from '../domain/prompt';
import type {
  AnalysisRecord,
  BlockReason,
  FailureCategory,
  ResolvedCitation,
} from '../domain/result';
import {
  MANIFEST_REVISION,
  OUTPUT_SCHEMA_REVISION,
  PROMPT_REVISION,
  RESULT_SCHEMA_REVISION,
  VALIDATION_RULES_REVISION,
} from '../domain/revisions';
import { screenSensitiveContent, type SensitiveHit } from '../domain/screening';
import { validateModelText, type ValidationResult } from '../domain/validation';
import {
  NO_USAGE,
  ProviderError,
  type AIAnalysisProvider,
  type ProviderOutcomeCertainty,
  type ProviderResult,
  type ProviderUsage,
} from './provider-port';

export interface AnalysisPricing {
  readonly inputUsdPerMTok: number;
  readonly outputUsdPerMTok: number;
  /** A label for this price pair, recorded with the result (prices are configuration, never built in). */
  readonly label: string;
}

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
  /** At most 3 (hard ceiling). */
  readonly maxAttempts?: number;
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

export interface RunRequest {
  /** The caller must state that the evidence is synthetic; without it nothing is sent. */
  readonly syntheticDataDeclared: boolean;
  /** Within one runner instance, the same key never causes a second provider call (in-memory scope only). */
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
}

export interface AnalysisRunner {
  run(snapshot: EvidenceSnapshot, request: RunRequest): Promise<AnalysisRecord>;
}

const HARD_MAX_ATTEMPTS = 3;
const REJECTED_TEXT_MAX = 8_000;
const COMPLETED_CACHE_MAX = 100;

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

const costOf = (inputTokens: number, outputTokens: number, pricing: AnalysisPricing): number =>
  Math.round(
    ((inputTokens * pricing.inputUsdPerMTok + outputTokens * pricing.outputUsdPerMTok) /
      1_000_000) *
      1e6,
  ) / 1e6;

const validPricing = (p: AnalysisPricing): boolean =>
  Number.isFinite(p.inputUsdPerMTok) &&
  p.inputUsdPerMTok >= 0 &&
  Number.isFinite(p.outputUsdPerMTok) &&
  p.outputUsdPerMTok >= 0 &&
  p.label.trim() !== '';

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

  async function execute(snapshot: EvidenceSnapshot, request: RunRequest): Promise<AnalysisRecord> {
    const startedMonotonic = clock.monotonicMs();
    const snapshotFingerprint = fingerprintSnapshot(snapshot);
    const manifest = buildInputManifest(snapshot, limits);
    const prompt = buildPrompt(manifest);
    const estimatedInputTokens = estimateTokens(prompt.instructions.length + prompt.input.length);
    const provider = config.provider;
    let attempts = 0;
    let providerCalls = 0;
    let usageTotals: ProviderUsage = NO_USAGE;
    let usageReported = false;
    let modelResolved: string | null = null;
    let responseId: string | null = null;
    let receivedResponse = false;

    const base = (): Pick<
      AnalysisRecord,
      | 'schemaVersion'
      | 'analysisId'
      | 'batchId'
      | 'createdAt'
      | 'advisory'
      | 'revisions'
      | 'evidenceSnapshotFingerprint'
      | 'syntheticDataDeclared'
    > => ({
      schemaVersion: RESULT_SCHEMA_REVISION,
      analysisId: newId(),
      batchId: snapshot.batchId,
      createdAt: clock.now().toISOString(),
      advisory: true,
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
      syntheticDataDeclared: request.syntheticDataDeclared,
    });

    const finish = (parts: {
      status: AnalysisRecord['status'];
      validationStatus?: AnalysisRecord['validationStatus'];
      output?: AnalysisRecord['output'];
      rejectedOutputText?: string | null;
      validation?: ValidationResult | null;
      insufficiency?: AnalysisRecord['insufficiency'];
      blocked?: AnalysisRecord['blocked'];
      failure?: AnalysisRecord['failure'];
    }): AnalysisRecord => {
      const real = provider.kind === 'REAL';
      const output = parts.output ?? null;
      const citedKeys = new Set<string>();
      if (output !== null) {
        output.observations.forEach((o) => o.evidenceKeys.forEach((k) => citedKeys.add(k)));
        output.hypotheses.forEach((h) =>
          [...h.supportingKeys, ...h.contradictingKeys].forEach((k) => citedKeys.add(k)),
        );
      }
      const resolvedCitations: ResolvedCitation[] = manifest.items
        .filter((i) => citedKeys.has(i.key))
        .map((i) => ({ key: i.key, kind: i.kind, refs: i.refs, lines: i.lines }));
      const applicationLimitations = [
        'AI output is advisory and unconfirmed; it is not an engineer decision, an RCA conclusion or an official PASS/FAIL.',
        ...(manifest.truncated
          ? [
              'Some evidence was omitted or shortened to fit the input limits; the analysis covers the prepared subset only.',
            ]
          : []),
        ...(provider.kind === 'DETERMINISTIC_TEST'
          ? [
              'Produced by a deterministic test provider; this is not evidence of live AI inference.',
            ]
          : []),
      ];
      const reported = usageReported;
      return {
        ...base(),
        status: parts.status,
        validationStatus: parts.validationStatus ?? 'NOT_VALIDATED',
        inference: {
          mode: receivedResponse ? (real ? 'LIVE_PROVIDER' : 'DETERMINISTIC_TEST') : 'NONE',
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
          store: false,
        },
        input: {
          manifestFingerprint: manifest.fingerprint,
          truncated: manifest.truncated,
          itemCount: manifest.items.length,
          estimatedInputTokens,
          manifest,
        },
        output,
        rejectedOutputText: parts.rejectedOutputText ?? null,
        resolvedCitations,
        validation: parts.validation ?? null,
        insufficiency: parts.insufficiency ?? null,
        blocked: parts.blocked ?? null,
        failure: parts.failure ?? null,
        applicationLimitations,
        usage: {
          attempts,
          reported,
          inputTokens: usageTotals.inputTokens,
          outputTokens: usageTotals.outputTokens,
          reasoningTokens: usageTotals.reasoningTokens,
          totalTokens: usageTotals.totalTokens,
          estimatedCostUsd:
            reported && usageTotals.inputTokens !== null && usageTotals.outputTokens !== null
              ? costOf(usageTotals.inputTokens, usageTotals.outputTokens, config.pricing)
              : null,
        },
        latencyMs: Math.max(0, Math.round(clock.monotonicMs() - startedMonotonic)),
      };
    };

    const blocked = (reason: BlockReason, detail: string, hits: readonly SensitiveHit[] = []) =>
      finish({ status: 'BLOCKED', blocked: { reason, detail, hits } });
    const failed = (
      category: FailureCategory,
      certainty: ProviderOutcomeCertainty | 'NOT_APPLICABLE',
      detail: string,
      httpStatus: number | null = null,
    ) => finish({ status: 'FAILED', failure: { category, certainty, detail, httpStatus } });

    // ---- pre-flight: nothing below can send data to a provider -------------------------------------------------------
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

    const sent = [prompt.instructions, prompt.input];
    const screening = screenSensitiveContent(sent);
    if (screening.blocked)
      return blocked(
        'SENSITIVE_CONTENT_BLOCKED',
        'The prepared evidence matched a sensitive-content pattern; nothing was sent.',
        screening.hits,
      );

    const sufficiency = assessSufficiency(manifest);
    if (!sufficiency.sufficient)
      return finish({
        status: 'INSUFFICIENT_EVIDENCE',
        insufficiency: {
          source: 'PRE_CHECK',
          missingCategories: sufficiency.missingCategories,
          detail: sufficiency.detail,
        },
      });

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

    // ---- provider call with bounded attempts ------------------------------------------------------------------------
    const deadlineAt = startedMonotonic + deadlineMs;
    let result: ProviderResult | null = null;
    let lastError: ProviderError | null = null;
    let anyUnknown = false;
    const external = request.signal;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const remaining = deadlineAt - clock.monotonicMs();
      if (remaining <= 0 || external?.aborted === true) break;
      attempts = attempt;
      providerCalls += 1;
      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      external?.addEventListener('abort', onExternalAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), Math.min(attemptTimeoutMs, remaining));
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
        const asProviderError =
          error instanceof ProviderError
            ? error
            : new ProviderError(
                controller.signal.aborted ? 'TIMEOUT' : 'NETWORK',
                'UNKNOWN',
                'The provider call failed.',
              );
        lastError = asProviderError;
        if (asProviderError.certainty === 'UNKNOWN') anyUnknown = true;
        if (!asProviderError.retryable || attempt >= maxAttempts) break;
        const exponential = backoff.baseMs * 2 ** (attempt - 1);
        const wait = Math.min(
          backoff.maxMs,
          Math.max(
            asProviderError.options.retryAfterMs ?? 0,
            exponential * (0.5 + clock.random() / 2),
          ),
        );
        if (wait >= deadlineAt - clock.monotonicMs()) break;
        try {
          await clock.sleep(wait, external ?? new AbortController().signal);
        } catch {
          break;
        }
      } finally {
        clearTimeout(timer);
        external?.removeEventListener('abort', onExternalAbort);
      }
    }

    if (result === null) {
      if (lastError !== null)
        return failed(
          lastError.category,
          anyUnknown ? 'UNKNOWN' : lastError.certainty,
          lastError.message,
          lastError.options.httpStatus ?? null,
        );
      return failed(
        'DEADLINE_EXCEEDED',
        anyUnknown ? 'UNKNOWN' : 'DEFINITE_NOT_PROCESSED',
        'The execution deadline or an abort ended the run before a response arrived.',
      );
    }

    receivedResponse = true;
    modelResolved = result.modelResolved;
    responseId = result.responseId;
    usageTotals = result.usage;
    usageReported = result.usage.inputTokens !== null || result.usage.outputTokens !== null;

    if (result.kind === 'REFUSED')
      return failed('PROVIDER_REFUSAL', 'PROCESSED', 'The model declined to answer.');
    if (result.kind === 'INCOMPLETE')
      return failed(
        'OUTPUT_INCOMPLETE',
        'PROCESSED',
        `The response was incomplete (${result.reason ?? 'unknown reason'}); it was not parsed.`,
      );

    const checked = validateModelText(result.outputText, manifest);
    const validationStatus = checked.validation.status;
    if (checked.output === null)
      return finish({
        status: 'COMPLETED',
        validationStatus,
        validation: checked.validation,
        rejectedOutputText: result.outputText.slice(0, REJECTED_TEXT_MAX),
      });
    return finish({
      status:
        checked.output.outcome === 'INSUFFICIENT_EVIDENCE' && validationStatus !== 'REJECTED'
          ? 'INSUFFICIENT_EVIDENCE'
          : 'COMPLETED',
      validationStatus,
      validation: checked.validation,
      // A rejected output is kept for audit but is never presented as an analysis (the status and validation say so).
      output: checked.output,
      insufficiency:
        checked.output.outcome === 'INSUFFICIENT_EVIDENCE' && validationStatus !== 'REJECTED'
          ? {
              source: 'MODEL',
              missingCategories: [],
              detail: 'The model reported that the evidence does not support an analysis.',
            }
          : null,
    });
  }

  return {
    async run(snapshot, request) {
      const key = request.idempotencyKey;
      if (key === undefined) return execute(snapshot, request);
      const fingerprint = sha256Hex(
        canonicalJson({ s: fingerprintSnapshot(snapshot), d: request.syntheticDataDeclared }),
      );
      const done = completed.get(key);
      if (done !== undefined) {
        if (done.fingerprint !== fingerprint) return conflict(snapshot, request);
        return done.record;
      }
      const running = inFlight.get(key);
      if (running !== undefined) {
        if (running.fingerprint !== fingerprint) return conflict(snapshot, request);
        return running.promise;
      }
      const promise = execute(snapshot, request).then(
        (record) => {
          inFlight.delete(key);
          // Only a result that is not an unknown provider outcome is remembered, so a retry of an unknown outcome is not blocked
          // by the cache (it is the caller's decision, and it is not exactly-once).
          if (record.failure?.certainty !== 'UNKNOWN') {
            completed.set(key, { fingerprint, record });
            if (completed.size > COMPLETED_CACHE_MAX)
              completed.delete(completed.keys().next().value as string);
          }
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

  function conflict(snapshot: EvidenceSnapshot, request: RunRequest): AnalysisRecord {
    // Same key, different input: refuse without touching the provider.
    const manifest = buildInputManifest(snapshot, limits);
    const prompt = buildPrompt(manifest);
    return {
      schemaVersion: RESULT_SCHEMA_REVISION,
      analysisId: newId(),
      batchId: snapshot.batchId,
      createdAt: clock.now().toISOString(),
      status: 'BLOCKED',
      validationStatus: 'NOT_VALIDATED',
      advisory: true,
      inference: {
        mode: 'NONE',
        liveInference: false,
        providerCalls: 0,
        notice: 'No provider call was made.',
      },
      provider: {
        name: config.provider.name,
        kind: config.provider.kind,
        modelRequested: config.model,
        modelResolved: null,
        responseId: null,
        store: false,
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
      evidenceSnapshotFingerprint: fingerprintSnapshot(snapshot),
      input: {
        manifestFingerprint: manifest.fingerprint,
        truncated: manifest.truncated,
        itemCount: manifest.items.length,
        estimatedInputTokens: estimateTokens(prompt.instructions.length + prompt.input.length),
        manifest,
      },
      output: null,
      rejectedOutputText: null,
      resolvedCitations: [],
      validation: null,
      insufficiency: null,
      blocked: {
        reason: 'IDEMPOTENCY_KEY_CONFLICT',
        detail: 'The idempotency key was already used with different input.',
        hits: [],
      },
      failure: null,
      applicationLimitations: [],
      usage: {
        attempts: 0,
        reported: false,
        inputTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        totalTokens: null,
        estimatedCostUsd: null,
      },
      latencyMs: 0,
      syntheticDataDeclared: request.syntheticDataDeclared,
    };
  }
}

/** Convenience for a single awaited run with no idempotency memory. */
export function runAnalysis(
  snapshot: EvidenceSnapshot,
  request: RunRequest,
  config: AnalysisRunnerConfig,
): Promise<AnalysisRecord> {
  return createAnalysisRunner(config).run(snapshot, { ...request, idempotencyKey: undefined });
}
