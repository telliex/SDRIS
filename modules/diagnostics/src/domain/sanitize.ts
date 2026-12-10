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
 * Makes one evidence string safe to place inside the data payload: control characters become spaces, whitespace is collapsed,
 * code-fence runs are neutralised, and the text is cut at `maxChars` with an explicit ellipsis (the cut is reported, never silent).
 */
export function sanitizeText(input: string, maxChars: number): Sanitized {
  const cleaned = input.replace(CONTROL, ' ').replace(/`{3,}/g, "'''").replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return { text: cleaned, cut: false };
  let end = Math.max(0, maxChars - 1);
  const last = cleaned.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // do not split a surrogate pair
  return { text: `${cleaned.slice(0, end)}…`, cut: true };
}

// Zero-width, bidirectional-override and control characters other than ordinary whitespace.
const INVISIBLE = new RegExp(
  // eslint-disable-next-line no-control-regex
  '[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ufeff]',
  'g',
);

/** Removes invisible characters without inserting a space (so a token they were hidden inside becomes visible again). */
export const stripInvisible = (input: string): string => input.replace(INVISIBLE, '');

/** Control, separator, zero-width and bidirectional characters become spaces (the same set `sanitizeText` uses). */
export const spaceOutControl = (input: string): string => input.replace(CONTROL, ' ');
