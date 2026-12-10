import { spaceOutControl, stripInvisible } from './sanitize';

export type SensitiveCategory =
  | 'PRIVATE_KEY'
  | 'CLOUD_ACCESS_KEY'
  | 'API_TOKEN'
  | 'JSON_WEB_TOKEN'
  | 'BEARER_CREDENTIAL'
  | 'CREDENTIAL_ASSIGNMENT'
  | 'URL_CREDENTIALS'
  | 'EMAIL_ADDRESS'
  | 'HIGH_ENTROPY_TOKEN';

export interface SensitiveHit {
  readonly category: SensitiveCategory;
  readonly count: number;
}

export interface ScreeningResult {
  readonly blocked: boolean;
  /** Categories and counts only: the matched text is never returned, logged or stored. */
  readonly hits: readonly SensitiveHit[];
}

/** Optional escaped or plain quote, as it appears in raw text and after JSON serialisation (`\"`). */
const Q = '(?:\\\\?["\'])?';
const MASK = '(?!(?:\\*+|x+|\\.+|#+|-+)(?:[\\s"\',;\\\\]|$))';

interface Rule {
  readonly category: SensitiveCategory;
  readonly pattern: RegExp;
  /** The same shape without word boundaries, applied to text with all whitespace removed (credentials split by line breaks). */
  readonly joined?: RegExp;
}

const RULES: readonly Rule[] = [
  { category: 'PRIVATE_KEY', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g },
  {
    category: 'CLOUD_ACCESS_KEY',
    // Partial prefixes count: a key cut short by an upstream limit is still a credential fragment.
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{8,}/g,
    joined: /(?:AKIA|ASIA)[0-9A-Z]{12,}/g,
  },
  {
    category: 'API_TOKEN',
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9-]{6,}|AIza[0-9A-Za-z_-]{20,})/g,
    // `sk-` is deliberately absent here: without word boundaries it matches ordinary words such as task-, disk- and risk-.
    joined:
      /(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{12,})/g,
  },
  { category: 'JSON_WEB_TOKEN', pattern: /\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,}){0,2}/g },
  {
    category: 'BEARER_CREDENTIAL',
    pattern:
      /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}|\bAuthorization\s*[:=]\s*(?:Basic|Bearer|Token)\s+\S{8,}/gi,
  },
  {
    category: 'CREDENTIAL_ASSIGNMENT',
    pattern: new RegExp(
      `\\b(?:pass(?:word|wd|phrase)?|secret|api[_-]?key|access[_-]?key|(?:access|auth|refresh|session|bearer|api)[_-]?token|client[_-]?secret|private[_-]?key|token|credential)s?${Q}\\s*[:=]\\s*${Q}${MASK}[^\\s"',;\\\\]{4,}`,
      'gi',
    ),
  },
  { category: 'URL_CREDENTIALS', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/gi },
  { category: 'EMAIL_ADDRESS', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  {
    category: 'HIGH_ENTROPY_TOKEN',
    // 40 or more token characters mixing upper case, lower case and digits (pure hexadecimal digests do not match).
    pattern:
      /(?<![A-Za-z0-9+/_=-])(?=[A-Za-z0-9+/_=-]{40,})(?=[^\s]*[a-z])(?=[^\s]*[A-Z])(?=[^\s]*\d)[A-Za-z0-9+/_=-]{40,}(?![A-Za-z0-9+/_=-])/g,
  },
];

const collapse = (text: string): string => text.replace(/\s+/g, ' ');

/**
 * Four views of one text: as given, with invisible characters turned into spaces, with them removed (a key hidden by
 * zero-width characters), and with all whitespace removed (a key split by a line break).
 */
function views(text: string): { readonly plain: string[]; readonly joined: string } {
  const stripped = collapse(stripInvisible(text));
  return {
    plain: [text, collapse(spaceOutControl(text)), stripped],
    joined: stripped.replace(/\s+/g, ''),
  };
}

/**
 * Defence in depth, not a guarantee. Screens each text in several views and reports categories and counts only.
 * Known credential shapes (including partial key prefixes), quoted and escaped assignments, e-mail addresses and
 * long mixed-case tokens block the request. NOT detected: public IP addresses, host names, free-form or low-entropy
 * secrets, secrets written as words, and anything the patterns do not describe.
 */
export function screenSensitiveContent(texts: readonly string[]): ScreeningResult {
  const totals = new Map<SensitiveCategory, number>();
  for (const text of texts) {
    const v = views(text);
    for (const rule of RULES) {
      let best = 0;
      for (const view of v.plain) best = Math.max(best, view.match(rule.pattern)?.length ?? 0);
      if (rule.joined !== undefined)
        best = Math.max(best, v.joined.match(rule.joined)?.length ?? 0);
      if (best > 0) totals.set(rule.category, (totals.get(rule.category) ?? 0) + best);
    }
  }
  const hits = [...totals].map(([category, count]) => ({ category, count }));
  return { blocked: hits.length > 0, hits };
}

/** Every string leaf of a JSON value (so the decoded payload is screened, not only its escaped serialisation). */
export function jsonStringLeaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) jsonStringLeaves(v, out);
  else if (typeof value === 'object' && value !== null)
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      jsonStringLeaves(v, out);
    }
  return out;
}
