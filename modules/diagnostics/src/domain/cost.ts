import type { ProviderUsage } from './provider-types';
import { screenSensitiveContent } from './screening';

export interface AnalysisPricing {
  readonly inputUsdPerMTok: number;
  readonly outputUsdPerMTok: number;
  /** A label for this price pair, recorded with the result (prices are configuration, never built in). */
  readonly label: string;
}

/** Display rounding only (nine decimals). Budget decisions are always taken on the unrounded values. */
const display = (n: number): number => Math.round(n * 1e9) / 1e9;

/** A reported token count above this is not credible (and could overflow arithmetic): it is treated as unknown, never as usage. */
export const MAX_REPORTED_TOKENS = 1e12;

/**
 * Supported bounds of the exported ledger. With every term inside these bounds the largest single cost is 1e12 tokens * 1000 USD per
 * million = 1e9 USD, so sums and display rounding (x 1e9) stay finite. Anything outside is refused at construction.
 */
export const COST_LIMITS = Object.freeze({
  maxUsdPerMTok: 1_000,
  maxBudgetUsd: 1_000,
  maxEstimatedInputTokens: 1e9,
  maxOutputTokens: 1e7,
});

/** Unrounded: a sub-micro-dollar budget must not be compared after rounding the cost to zero. */
export const costOf = (
  inputTokens: number,
  outputTokens: number,
  pricing: AnalysisPricing,
): number =>
  (inputTokens * pricing.inputUsdPerMTok + outputTokens * pricing.outputUsdPerMTok) / 1_000_000;

export interface CostRecord {
  /** Cost of the usage the provider reported; `null` when none is known and the execution is incomplete. Unknown is never zero. */
  readonly knownUsd: number | null;
  /** False when some request may have been processed without a usable usage report. */
  readonly complete: boolean;
  /** Worst-case additional charge from requests whose cost is unknown or only partly known. */
  readonly unknownExposureUsd: number;
  /**
   * Known cost plus unknown exposure, ESTIMATED from the configured prices and bounds. For simulated AI-01 it is a conservative
   * estimate, not a guaranteed billing maximum and not a production spending cap.
   */
  readonly estimatedExposureUsd: number;
  readonly budgetUsd: number;
  readonly pricingLabel: string;
}

export interface UsageTotals {
  readonly reportedResponses: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly totalTokens: number | null;
}

/**
 * Cumulative accounting over one whole execution. A response with usage adds known cost; a response with partial usage adds
 * the known part and counts the rest as exposure; a request that may have been processed without a usage report counts a
 * full worst-case attempt as exposure. A request that was definitely not processed costs nothing.
 */
export class CostLedger {
  #known = 0;
  #anyKnown = false;
  #exposure = 0;
  #complete = true;
  #reported = 0;
  #sums: {
    input: number | null;
    output: number | null;
    reasoning: number | null;
    total: number | null;
  } = {
    input: null,
    output: null,
    reasoning: null,
    total: null,
  };

  /** An immutable internal copy: changing the caller's pricing object afterwards cannot change a budget decision. */
  private readonly pricing: AnalysisPricing;

  constructor(
    pricing: AnalysisPricing,
    private readonly budgetUsd: number,
    private readonly estimatedInputTokens: number,
    private readonly maxOutputTokens: number,
  ) {
    // The caller's pricing object is read EXACTLY ONCE per property, before anything is checked. Validation and storage then use
    // these captured primitives, so a getter that answers differently the second time cannot change the stored price.
    if (typeof pricing !== 'object' || pricing === null)
      throw new RangeError('Cost configuration is outside the supported range.');
    const inputPrice: unknown = pricing.inputUsdPerMTok;
    const outputPrice: unknown = pricing.outputUsdPerMTok;
    const label: unknown = pricing.label;
    const within = (n: unknown, max: number): n is number =>
      typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max;
    if (
      !within(inputPrice, COST_LIMITS.maxUsdPerMTok) ||
      !within(outputPrice, COST_LIMITS.maxUsdPerMTok) ||
      !within(budgetUsd, COST_LIMITS.maxBudgetUsd) ||
      !within(estimatedInputTokens, COST_LIMITS.maxEstimatedInputTokens) ||
      !within(maxOutputTokens, COST_LIMITS.maxOutputTokens) ||
      !Number.isInteger(maxOutputTokens) ||
      typeof label !== 'string' ||
      label.trim() === '' ||
      label.length > 64 ||
      screenSensitiveContent([label]).blocked
    )
      throw new RangeError('Cost configuration is outside the supported range.');
    // A new inert object of captured primitives: no caller-owned reference or accessor is kept.
    this.pricing = Object.freeze({
      inputUsdPerMTok: inputPrice,
      outputUsdPerMTok: outputPrice,
      label,
    });
  }

  /** Worst case of one further attempt: the estimated input and the full output allowance. */
  get perAttemptWorstUsd(): number {
    return costOf(this.estimatedInputTokens, this.maxOutputTokens, this.pricing);
  }

  recordResponse(usage: ProviderUsage): void {
    // A provider-reported figure that is not a finite, non-negative number is unknown, never zero.
    const clean = (n: number | null): number | null =>
      typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= MAX_REPORTED_TOKENS ? n : null;
    const inputTokens = clean(usage.inputTokens);
    const outputTokens = clean(usage.outputTokens);
    const add = (key: 'input' | 'output' | 'reasoning' | 'total', value: number | null) => {
      if (value !== null) this.#sums[key] = (this.#sums[key] ?? 0) + value;
    };
    add('input', inputTokens);
    add('output', outputTokens);
    add('reasoning', clean(usage.reasoningTokens));
    add('total', clean(usage.totalTokens));
    if (inputTokens === null && outputTokens === null) {
      this.recordUnknownAttempt();
      return;
    }
    this.#reported += 1;
    this.#anyKnown = true;
    if (inputTokens !== null)
      this.#known += (inputTokens * this.pricing.inputUsdPerMTok) / 1_000_000;
    else {
      this.#exposure += costOf(this.estimatedInputTokens, 0, this.pricing);
      this.#complete = false;
    }
    if (outputTokens !== null)
      this.#known += (outputTokens * this.pricing.outputUsdPerMTok) / 1_000_000;
    else {
      this.#exposure += costOf(0, this.maxOutputTokens, this.pricing);
      this.#complete = false;
    }
  }

  /** A request that may have been processed (and billed) without a usable usage report. */
  recordUnknownAttempt(): void {
    this.#exposure += this.perAttemptWorstUsd;
    this.#complete = false;
  }

  /** Whether one more attempt fits in the budget on top of everything already known or possibly owed. */
  canAffordAnotherAttempt(): boolean {
    const total = this.#known + this.#exposure + this.perAttemptWorstUsd;
    return Number.isFinite(total) && total <= this.budgetUsd;
  }

  cost(): CostRecord {
    // Defence in depth: the bounds above make overflow impossible, but a non-finite figure must never be serialised (as null) next to
    // a "complete" flag. It becomes an incomplete record with a finite, deliberately huge exposure.
    const total = (this.#anyKnown ? this.#known : 0) + this.#exposure;
    const roundedKnown = display(this.#known);
    const roundedExposure = display(this.#exposure);
    const roundedTotal = display(total);
    // The ROUNDED values are checked too: rounding must not be where a finite figure becomes Infinity.
    const finite = [
      this.#known,
      this.#exposure,
      total,
      roundedKnown,
      roundedExposure,
      roundedTotal,
    ].every(Number.isFinite);
    const known = finite ? roundedKnown : null;
    const exposure = finite ? roundedExposure : Number.MAX_VALUE;
    return {
      knownUsd: !finite ? null : this.#anyKnown ? known : this.#complete ? 0 : null,
      complete: this.#complete && finite,
      unknownExposureUsd: exposure,
      estimatedExposureUsd: finite ? roundedTotal : Number.MAX_VALUE,
      budgetUsd: this.budgetUsd,
      pricingLabel: this.pricing.label,
    };
  }

  usage(): UsageTotals {
    return {
      reportedResponses: this.#reported,
      inputTokens: this.#sums.input,
      outputTokens: this.#sums.output,
      reasoningTokens: this.#sums.reasoning,
      totalTokens: this.#sums.total,
    };
  }
}
