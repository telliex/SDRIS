export interface Sanitized {
  readonly text: string;
  readonly cut: boolean;
}

// Control characters, line/paragraph separators, zero-width and bidirectional-override characters become spaces.
// Built from a string so that no raw separator character appears in this source file.
const CONTROL = new RegExp(
  // eslint-disable-next-line no-control-regex
  '[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069\\ufeff]',
  'g',
);

/**
 * The numeral-integrity marker: U+FFFD, the replacement character the Evidence excerpt builder already writes for a control character.
 * It is the only thing the sanitizer adds to a text, and only next to a numeral (AI-01R-F17).
 */
export const NUMERAL_INTEGRITY_MARK = String.fromCodePoint(0xfffd);

// Zero-width, bidirectional-override and control characters other than ordinary whitespace (tab, line feed, carriage return).
const INVISIBLE_CLASS =
  '[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ufeff]';
// A run of invisible characters that touches a digit on either side. Replacing it with a SPACE would let the sanitizer manufacture a
// number the original text never contained: `2<ZWJ> V` would become `2 V`, and `1<ZWSP>24 V` would become `1 24 V`, whose `24 V`
// then grounds a claim about a fragment of an original `124 V`.
const INVISIBLE_RUN = new RegExp(`${INVISIBLE_CLASS}+`, 'g');
const NUMERAL_BREAK = new RegExp(
  `(?<=\\p{Nd})${INVISIBLE_CLASS}+|${INVISIBLE_CLASS}+(?=\\p{Nd})`,
  'gu',
);
const NUMERAL_CHAR = /[\p{Nd}.,]/u;

/**
 * Makes one evidence string safe to place inside the data payload: control characters become spaces, whitespace is collapsed,
 * code-fence runs are neutralised, and the text is cut at `maxChars` with an explicit ellipsis (the cut is reported, never silent).
 *
 * Numeral integrity (AI-01R-F17): an invisible or control run that touches a digit becomes {@link NUMERAL_INTEGRITY_MARK}, not a space,
 * and a numeral that the cut splits is followed by the same mark. The provider-facing text still has the invisible characters
 * removed; the mark only tells the grounding lexer that the numeral beside it is not a number the original text contained.
 */
/**
 * The numeral-integrity step shared by SOURCE and CLAIM text (F18 WP-C): an invisible or control run that touches a digit becomes the
 * marker, any other hidden character becomes a space, and horizontal whitespace runs collapse to one space. Line breaks and every other character are kept, so a sign on its own
 * line stays a separate row and no span is invented. Claim text is not otherwise sanitized.
 */
export const claimNumericText = (input: string): string =>
  input
    .replace(NUMERAL_BREAK, NUMERAL_INTEGRITY_MARK)
    // A hidden character that touches no digit becomes a space, exactly as in the source: it must not stand between the parts of an
    // expression (`1 /<ZWSP>(((4)))`) and so make it look like two independent quantities (F19 WP-C).
    .replace(INVISIBLE_RUN, ' ')
    .replace(/[ \t\u00a0]+/g, ' ');

export function sanitizeText(input: string, maxChars: number): Sanitized {
  const cleaned = input
    .replace(NUMERAL_BREAK, NUMERAL_INTEGRITY_MARK)
    .replace(CONTROL, ' ')
    .replace(/`{3,}/g, "'''")
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxChars) return { text: cleaned, cut: false };
  let end = Math.max(0, maxChars - 1);
  if (isHighSurrogate(cleaned.charCodeAt(end - 1))) end -= 1; // do not split a surrogate pair
  // The cut falls inside a numeral (`24` of `245`, `1.` of `1.5`, `24` of `24V`): the kept digits are not a number the original
  // contained. Keep one character less and put the mark between them and the ellipsis, so the incomplete numeral never grounds a value.
  if (end > 1 && NUMERAL_CHAR.test(cleaned[end - 1] as string) && !/\s/.test(cleaned[end] ?? ' ')) {
    end -= 1;
    if (isHighSurrogate(cleaned.charCodeAt(end - 1))) end -= 1;
    return { text: `${cleaned.slice(0, end)}${NUMERAL_INTEGRITY_MARK}…`, cut: true };
  }
  return { text: `${cleaned.slice(0, end)}…`, cut: true };
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

// Zero-width, bidirectional-override and control characters other than ordinary whitespace.
const INVISIBLE = new RegExp(INVISIBLE_CLASS, 'g');

/** Removes invisible characters without inserting a space (so a token they were hidden inside becomes visible again). */
export const stripInvisible = (input: string): string => input.replace(INVISIBLE, '');

/** Control, separator, zero-width and bidirectional characters become spaces (the same set `sanitizeText` uses). */
export const spaceOutControl = (input: string): string => input.replace(CONTROL, ' ');
