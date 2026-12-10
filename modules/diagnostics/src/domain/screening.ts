export type SensitiveCategory =
  | 'PRIVATE_KEY'
  | 'CLOUD_ACCESS_KEY'
  | 'API_TOKEN'
  | 'JSON_WEB_TOKEN'
  | 'BEARER_CREDENTIAL'
  | 'CREDENTIAL_ASSIGNMENT'
  | 'URL_CREDENTIALS'
  | 'EMAIL_ADDRESS';

export interface SensitiveHit {
  readonly category: SensitiveCategory;
  readonly count: number;
}

export interface ScreeningResult {
  readonly blocked: boolean;
  /** Categories and counts only: the matched text is never returned, logged or stored. */
  readonly hits: readonly SensitiveHit[];
}

const RULES: readonly { readonly category: SensitiveCategory; readonly pattern: RegExp }[] = [
  { category: 'PRIVATE_KEY', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g },
  { category: 'CLOUD_ACCESS_KEY', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    category: 'API_TOKEN',
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})/g,
  },
  {
    category: 'JSON_WEB_TOKEN',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  },
  { category: 'BEARER_CREDENTIAL', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi },
  {
    category: 'CREDENTIAL_ASSIGNMENT',
    pattern:
      /\b(?:pass(?:word|wd)?|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\s*[:=]\s*["']?[^\s"',;]{4,}/gi,
  },
  { category: 'URL_CREDENTIALS', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/gi },
  { category: 'EMAIL_ADDRESS', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
];

/**
 * Defence in depth, not a guarantee: known credential shapes and e-mail addresses in the text that would be sent to the
 * provider block the request. Public IP addresses, host names and free-form secrets are NOT detected.
 */
export function screenSensitiveContent(texts: readonly string[]): ScreeningResult {
  const counts = new Map<SensitiveCategory, number>();
  for (const text of texts) {
    for (const { category, pattern } of RULES) {
      const found = text.match(pattern)?.length ?? 0;
      if (found > 0) counts.set(category, (counts.get(category) ?? 0) + found);
    }
  }
  const hits = [...counts].map(([category, count]) => ({ category, count }));
  return { blocked: hits.length > 0, hits };
}
