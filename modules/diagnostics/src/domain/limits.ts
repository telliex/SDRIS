export interface AnalysisLimits {
  /** Items sent to the model, including the one batch-context item. */
  readonly maxItems: number;
  readonly maxItemChars: number;
  readonly maxAttributeChars: number;
  /** Conservative estimate (characters / 3) of instructions + input. */
  readonly maxInputTokens: number;
  /** Includes reasoning tokens on models that reason. */
  readonly maxOutputTokens: number;
  /** Worst case (estimated input + maximum output at the configured prices). */
  readonly maxCostUsd: number;
}

export const DEFAULT_ANALYSIS_LIMITS: AnalysisLimits = {
  maxItems: 150,
  maxItemChars: 600,
  maxAttributeChars: 300,
  maxInputTokens: 30_000,
  maxOutputTokens: 8_000,
  maxCostUsd: 0.5,
};

/** Conservative token estimate from UTF-8 BYTES (not characters): non-ASCII text costs more tokens per character. */
export const estimateTokens = (bytes: number): number => Math.ceil(bytes / 3);
