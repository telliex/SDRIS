import { MAX_EXCERPT_LINE, MAX_EXCERPT_LINES, type EvidenceExcerpt, type LogLine } from '../types';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const clean = (text: string): { text: string; cut: boolean } => {
  const printable = text.replace(CONTROL, '�');
  return printable.length > MAX_EXCERPT_LINE
    ? { text: `${printable.slice(0, MAX_EXCERPT_LINE)}…`, cut: true }
    : { text: printable, cut: false };
};

/** Builds the evidence excerpt for a set of matching lines (first {@link MAX_EXCERPT_LINES} are quoted). */
export function excerptOf(lines: readonly LogLine[]): EvidenceExcerpt {
  const first = lines[0];
  const last = lines[lines.length - 1];
  if (first === undefined || last === undefined)
    throw new Error('an excerpt needs at least one line');
  let truncated = lines.length > MAX_EXCERPT_LINES;
  const quoted = lines.slice(0, MAX_EXCERPT_LINES).map((line) => {
    const c = clean(line.text);
    truncated ||= c.cut;
    return `L${line.number}: ${c.text}`;
  });
  return {
    lineStart: first.number,
    lineEnd: last.number,
    excerpt: quoted.join('\n'),
    truncated,
  };
}

export const cleanForDisplay = (text: string): string => clean(text).text;
