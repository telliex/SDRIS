import {
  NO_USAGE,
  type AIAnalysisProvider,
  type ProviderRequest,
  type ProviderResult,
} from '../application/provider-port';

export type FakeStep =
  | ProviderResult
  | Error
  | ((request: ProviderRequest, signal: AbortSignal) => Promise<ProviderResult> | ProviderResult);

/**
 * Deterministic provider for automated tests ONLY. It lives under `src/testing`, is not exported from the public entrypoint,
 * and identifies itself as `DETERMINISTIC_TEST`, so no result it produces can be mistaken for live inference.
 */
export class FakeProvider implements AIAnalysisProvider {
  readonly name = 'deterministic-fake';
  readonly kind = 'DETERMINISTIC_TEST' as const;
  readonly calls: ProviderRequest[] = [];
  #index = 0;

  constructor(private readonly script: readonly FakeStep[]) {}

  async analyze(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult> {
    this.calls.push(request);
    const step = this.script[Math.min(this.#index, this.script.length - 1)];
    this.#index += 1;
    if (step === undefined) throw new Error('The fake provider has no scripted step.');
    if (step instanceof Error) throw step;
    if (typeof step === 'function') return step(request, signal);
    return step;
  }
}

export const completed = (
  output: unknown,
  extra: Partial<Extract<ProviderResult, { kind: 'COMPLETED' }>> = {},
): ProviderResult => ({
  kind: 'COMPLETED',
  outputText: typeof output === 'string' ? output : JSON.stringify(output),
  modelResolved: 'fake-model-2026-01-01',
  responseId: 'resp_fake',
  usage: { inputTokens: 1_000, outputTokens: 400, reasoningTokens: 100, totalTokens: 1_400 },
  ...extra,
});

export { NO_USAGE };
