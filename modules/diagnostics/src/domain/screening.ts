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
  | 'HIGH_ENTROPY_TOKEN'
  /** Supported encodings were still unfolding when the bounded decoder stopped: the text cannot be assessed, so it is not safe. */
  | 'UNRESOLVED_ENCODING';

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
const NAMES =
  'pass(?:word|wd|phrase)?|pwd|secret|api[ _-]?key|access[ _-]?key|(?:access|auth|refresh|session|bearer|api)[ _-]?token|client[ _-]?secret|private[ _-]?key|token|credential';
/** Credential names whose letters may be separated by whitespace or line breaks ("pass\nword=..."). The value is read as usual. */
const FRAGMENT_NAMES = [
  'password',
  'passwd',
  'passphrase',
  'pwd',
  'secret',
  'apikey',
  'token',
  'credential',
]
  .map((n) => [...n].join('\\s*'))
  .join('|');
const MASK =
  '(?!(?:\\*+|x+|\\.+|#+|-+|null|none|nil|empty|unset|undefined|required|hidden|redacted|masked|removed|n/a|true|false)(?:[\\s"\',;\\\\]|$))';

interface Rule {
  readonly category: SensitiveCategory;
  readonly pattern: RegExp;
  /** The same shape without word boundaries, applied to text with all whitespace removed (credentials split by line breaks). */
  readonly joined?: RegExp;
  /** A further test of one candidate match (for example a minimum length of the matched span itself). */
  readonly accept?: (matched: string) => boolean;
  /** Procedural detection for shapes a pattern cannot express (chunked tokens): the number of hits in one view. */
  readonly scan?: (view: string) => number;
}

const MAX_FRAGMENT_CHUNKS = 40;
const FRAGMENT_WINDOW = 800;
const CHUNK = /(\s*)([A-Za-z0-9_-]+)/y;

/**
 * Tokens of a supported family (`sk-`, `AIza`, `eyJ`) split by whitespace into chunks of ANY size. After a case-sensitive,
 * boundary-anchored prefix the following token-alphabet chunks are read; a hit is a run of at least four chunks of the same size
 * (a fragmenter splits evenly: sizes may differ by one, and the last chunk may be shorter) holding at least sixteen token characters
 * (eight, and three chunks, for `eyJ`; an `eyJ` whose first chunk touches the prefix needs no even sizes). Ordinary words do not read this way: they are neither even nor long enough.
 * Bounded: at most 40 chunks of an 800-character window per prefix. Chunks of different sizes mixed on purpose are NOT detected here.
 */
function fragmentedTokens(view: string): number {
  let hits = 0;
  for (const prefix of view.matchAll(/\b(?:sk-|AIza|eyJ)/g)) {
    const start = (prefix.index ?? 0) + prefix[0].length;
    const window = view.slice(start, start + FRAGMENT_WINDOW);
    const sizes: number[] = [];
    let adjacent = false;
    CHUNK.lastIndex = 0;
    for (
      let m = CHUNK.exec(window);
      m !== null && sizes.length < MAX_FRAGMENT_CHUNKS;
      m = CHUNK.exec(window)
    ) {
      if (sizes.length === 0) adjacent = m[1] === '';
      sizes.push((m[2] as string).length);
    }
    const jwt = prefix[0] === 'eyJ';
    const minTotal = jwt ? 8 : 16;
    for (let n = jwt && adjacent ? 2 : jwt ? 3 : 4; n <= sizes.length; n += 1) {
      const total = sizes.slice(0, n).reduce((a, b) => a + b, 0);
      if (total < minTotal) continue;
      if (jwt && adjacent) hits += 1;
      else {
        const body = sizes.slice(0, n - 1);
        const spread = Math.max(...body) - Math.min(...body);
        if (spread <= (n >= 5 ? 1 : 0) && (sizes[n - 1] as number) <= Math.max(...body)) hits += 1;
      }
      if (hits > 0) break;
    }
  }
  return hits;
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
    // The same supported token alphabet as the contiguous rule above (letters, digits, `_` and `-`), fragmented by whitespace.
    // Prefix-aware: `\b` keeps it away from words such as disk-, task- and risk-. Every fragment is a chunk of four or more token
    // characters, at most five chunks are joined, and the matched span must hold at least sixteen token characters after the prefix (`accept`). A token starts either
    // right after the prefix (a first chunk with an upper-case letter, a digit, `_` or `-`, or a lowercase run of eight or more letters), or
    // after whitespace with a first chunk that does not read as an ordinary lowercase word (it contains an
    // upper-case letter, a digit, `_` or `-`, or it is a lowercase run of twelve or more letters). No digit is required: an
    // all-letter token is a token. Not blanket whitespace removal.
    category: 'API_TOKEN',
    // The matched span itself must hold at least sixteen token characters after the prefix (following prose does not count).
    accept: (matched) => matched.replace(/^(?:sk-|AIza)/, '').replace(/\s+/g, '').length >= 16,
    pattern:
      /\b(?:sk-|AIza)(?:(?:(?=[A-Za-z0-9_-]*[A-Z0-9_-])[A-Za-z0-9_-]{4,}|[a-z]{8,})(?:\s+[A-Za-z0-9_-]{4,}){0,4}|\s+(?:(?=[A-Za-z0-9_-]*[A-Z0-9_-])[A-Za-z0-9_-]{4,}|[a-z]{12,})(?:\s+[A-Za-z0-9_-]{4,}){0,4})/g,
  },
  {
    // Chunks of any size: see `fragmentedTokens`.
    category: 'API_TOKEN',
    pattern: /(?!)/g,
    scan: fragmentedTokens,
  },
  {
    // `eyJ` is the base64 of `{"`: a first chunk of eight or more token characters after whitespace is a fragmented token.
    category: 'JSON_WEB_TOKEN',
    pattern: /\beyJ\s+[A-Za-z0-9_-]{8,}/g,
  },
  {
    category: 'BEARER_CREDENTIAL',
    pattern:
      /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}|\bAuthorization\s*[:=]\s*(?:Basic|Bearer|Token)\s+\S{8,}/gi,
  },
  {
    category: 'CREDENTIAL_ASSIGNMENT',
    pattern: new RegExp(`\\b(?:${NAMES})s?${Q}\\s*[:=]\\s*${Q}${MASK}[^\\s"',;\\\\]{1,}`, 'gi'),
  },
  {
    // A bearer token split by line breaks or spaces into chunks of eight or more characters, with a digit somewhere in it.
    category: 'BEARER_CREDENTIAL',
    pattern:
      /\bBearer\s+(?=(?:[A-Za-z0-9._~+/=-]+\s+){0,3}[A-Za-z0-9._~+/=-]*\d)(?:[A-Za-z0-9._~+/=-]{8,}\s+){1,3}[A-Za-z0-9._~+/=-]{4,}/g,
  },
  {
    category: 'CREDENTIAL_ASSIGNMENT',
    pattern: new RegExp(
      `\\b(?:${FRAGMENT_NAMES})s?${Q}\\s*[:=]\\s*${Q}${MASK}[^\\s"',;\\\\]{1,}`,
      'gi',
    ),
  },
  {
    // "password is Hunter2xyz": only when the value looks like a secret (it contains a digit), so "password is incorrect" passes.
    category: 'CREDENTIAL_ASSIGNMENT',
    pattern: new RegExp(
      `\\b(?:${NAMES})s?${Q}\\s+(?:is|was|equals)\\s+${Q}(?=[^\\s]*\\d)[^\\s"',;\\\\]{6,}`,
      'gi',
    ),
  },
  { category: 'URL_CREDENTIALS', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/gi },
  { category: 'EMAIL_ADDRESS', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  {
    category: 'HIGH_ENTROPY_TOKEN',
    // 40 or more token characters mixing upper case, lower case and digits (pure hexadecimal digests do not match).
    pattern:
      /(?<![A-Za-z0-9+/_=-])(?=[A-Za-z0-9+/_=-]{40,})(?=[A-Za-z0-9+/_=-]*[a-z])(?=[A-Za-z0-9+/_=-]*[A-Z])(?=[A-Za-z0-9+/_=-]*\d)[A-Za-z0-9+/_=-]{40,}(?![A-Za-z0-9+/_=-])/g,
  },
];

const collapse = (text: string): string => text.replace(/\s+/g, ' ');

/**
 * Views of one text: as given, with invisible characters turned into spaces or removed (a key hidden by zero-width
 * characters), Unicode-NFKC-normalised, URL-decoded and numeric-entity-decoded, and with all whitespace removed (a key split by a line break).
 */
function decoded(text: string): string[] {
  const nfkc = text.normalize('NFKC');
  let url = nfkc;
  try {
    url = decodeURIComponent(nfkc);
  } catch {
    url = nfkc.replace(/%([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  }
  const entities = url
    .replace(/&#(\d{1,6});/g, (_m, d: string) =>
      String.fromCodePoint(Math.min(Number(d), 0x10ffff)),
    )
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, h: string) =>
      String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)),
    );
  return [nfkc, url, entities];
}

function viewsOf(text: string): { readonly plain: string[]; readonly joined: string } {
  const stripped = collapse(stripInvisible(text));
  const variants = decoded(stripped);
  return {
    plain: [text, collapse(spaceOutControl(text)), stripped, ...variants],
    joined: (variants[variants.length - 1] as string).replace(/\s+/g, ''),
  };
}

const MAX_BASES = 64;
const MAX_ROUNDS = 8;

/** One step of each decoding, applied to one text. Each is cheap and total (it never throws). */
function decodeSteps(text: string): string[] {
  const steps = [unescapeJsonText(text), text.normalize('NFKC')];
  try {
    steps.push(decodeURIComponent(text));
  } catch {
    steps.push(
      text.replace(/%([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))),
    );
  }
  steps.push(
    text
      .replace(/&#(\d{1,6});/g, (_m, d: string) =>
        String.fromCodePoint(Math.min(Number(d), 0x10ffff)),
      )
      .replace(/&#x([0-9a-f]{1,6});/gi, (_m, h: string) =>
        String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)),
      ),
  );
  return steps;
}

/**
 * Every text is screened as written AND after its decodings (JSON string escapes, NFKC, URL escapes, numeric entities), applied
 * repeatedly until nothing new appears (bounded), so layered encodings in any order (`%5Cu0070`, `\\u0070`, full-width letters
 * behind an escape) are seen as written. Decoding comes before the whitespace and invisible-character views.
 */
function views(text: string): {
  readonly plain: string[];
  readonly joined: string[];
  readonly exhausted: boolean;
} {
  const bases = new Set<string>([text]);
  let frontier = [text];
  let round = 0;
  let capped = false;
  for (; round < MAX_ROUNDS && frontier.length > 0; round += 1) {
    const next: string[] = [];
    for (const base of frontier)
      for (const step of decodeSteps(base))
        if (!bases.has(step)) {
          if (bases.size >= MAX_BASES) capped = true;
          else {
            bases.add(step);
            next.push(step);
          }
        }
    frontier = next;
  }
  // Still unfolding when the limit was reached: the content cannot be assessed, which is never treated as safe.
  const exhausted = capped || frontier.length > 0;
  const plain: string[] = [];
  const joined: string[] = [];
  for (const base of bases) {
    const v = viewsOf(base);
    plain.push(...v.plain);
    joined.push(v.joined);
  }
  return { plain, joined, exhausted };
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
    if (v.exhausted)
      totals.set('UNRESOLVED_ENCODING', (totals.get('UNRESOLVED_ENCODING') ?? 0) + 1);
    for (const rule of RULES) {
      let best = 0;
      for (const view of v.plain) {
        const found = view.match(rule.pattern) ?? [];
        const count = rule.accept === undefined ? found.length : found.filter(rule.accept).length;
        best = Math.max(best, count, rule.scan === undefined ? 0 : rule.scan(view));
      }
      if (rule.joined !== undefined)
        for (const j of v.joined) best = Math.max(best, j.match(rule.joined)?.length ?? 0);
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

/** Decodes JSON string escapes (`\\u0070`, `\\n`, `\\"`) in text that may not be valid JSON, so an escaped credential is seen as written. */
export function unescapeJsonText(text: string): string {
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(
      /\\([\\"/bfnrt])/g,
      (_m, c: string) => ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[c as 'b'] ?? c,
    );
}

/**
 * Screens untrusted model output as DATA, whether or not it is valid JSON and whether or not it matches the schema: the raw
 * text, the text with JSON escapes decoded, and (when it parses) every key and string value, singly and joined.
 */
export function screenModelPayload(text: string): ScreeningResult {
  const texts = [text, unescapeJsonText(text)];
  try {
    const leaves = jsonStringLeaves(JSON.parse(text));
    // Leaves are also decoded once more: a value that is itself escape text (a double-escaped credential) is seen as written.
    texts.push(...leaves, leaves.join('\n'), ...leaves.map(unescapeJsonText));
  } catch {
    /* not valid JSON: the raw and unescaped views above still apply */
  }
  return screenSensitiveContent(texts);
}
