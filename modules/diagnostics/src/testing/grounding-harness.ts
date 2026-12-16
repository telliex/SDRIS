/**
 * Test harness for the F21 grounding specs (AI-01R-F21-C1). Synthetic data and the FakeProvider only.
 *
 * `mirrorExcerpt` reproduces the observable output of the Evidence excerpt builder (`excerptOf`): at most three quoted lines, each as
 * `L<n>: <text>`, a line longer than 300 characters cut to 300 followed by U+2026, and control characters replaced by U+FFFD. Diagnostics
 * must not import Evidence (ADR-028; `check:architecture` rejects it), so the mirror is kept here and its equivalence to the real builder
 * was checked differentially outside the repository and recorded in the F21-C1 report.
 */
import { createAnalysisRunner } from '../application/run-analysis';
import type { ManifestItem } from '../domain/input-manifest';
import { FakeProvider, completed } from './fake-provider';
import { checkOf, dimmEccSnapshot, validOutput } from './fixtures';

const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, label: 't/1' };
const MAX_EXCERPT_LINE = 300;
const MAX_EXCERPT_LINES = 3;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export interface MirroredExcerpt {
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly excerpt: string;
  readonly truncated: boolean;
}

export function mirrorExcerpt(texts: readonly string[], first = 5): MirroredExcerpt {
  if (texts.length === 0) throw new Error('an excerpt needs at least one line');
  let truncated = texts.length > MAX_EXCERPT_LINES;
  const quoted = texts.slice(0, MAX_EXCERPT_LINES).map((raw, i) => {
    const printable = raw.replace(CONTROL, '�');
    const cut = printable.length > MAX_EXCERPT_LINE;
    truncated ||= cut;
    return `L${first + i}: ${cut ? `${printable.slice(0, MAX_EXCERPT_LINE)}…` : printable}`;
  });
  return {
    lineStart: first,
    lineEnd: first + texts.length - 1,
    excerpt: quoted.join('\n'),
    truncated,
  };
}

/** One unparsed section of the snapshot; its manifest keys follow the batch context key (`E2`, `E3`, ...). */
export interface Section {
  readonly excerpt: string;
  readonly lineStart?: number;
  readonly lineEnd?: number;
}
export const section = (excerpt: string, lineStart = 5, lineEnd = 9): Section => ({
  excerpt,
  lineStart,
  lineEnd,
});
/** A one-section source: a bench line, then the rows under test. */
export const rows = (...lines: string[]): Section[] => [
  section(`L4: Bench retest of the power supply, log excerpt follows.\n${lines.join('\n')}`),
];

export type ClaimField = 'observation' | 'recommendation';
export interface Outcome {
  readonly status: string;
  readonly codes: readonly string[];
}

/** The final FakeProvider runner outcome of one claim against the given sections. */
export async function outcome(
  sections: readonly Section[],
  claim: string,
  key = 'E2',
  field: ClaimField = 'observation',
): Promise<Outcome> {
  const snapshot = dimmEccSnapshot();
  const log = snapshot.logs[0];
  if (log === undefined) throw new Error('fixture has no log');
  const staged = {
    ...snapshot,
    logs: [
      {
        ...log,
        findings: [],
        testResults: [],
        unparsed: sections.map((s) => ({
          reason: 'NO_RULE',
          lineStart: s.lineStart ?? 5,
          lineEnd: s.lineEnd ?? 9,
          excerpt: s.excerpt,
        })),
      },
    ],
  };
  const output =
    field === 'observation'
      ? validOutput({ observations: [{ text: claim, evidenceKeys: [key] }] })
      : validOutput({
          observations: [{ text: 'Measured voltage 24 V.', evidenceKeys: [key] }],
          suggestedChecks: [checkOf({ purpose: claim, hypothesisIndexes: [] })],
        });
  const record = await createAnalysisRunner({
    provider: new FakeProvider([completed(output)]),
    model: 'm',
    pricing: PRICING,
  }).run(staged as never, { syntheticDataDeclared: true } as never);
  return {
    status: record.validationStatus as string,
    codes: (record.validation?.issues ?? []).map((issue) => issue.code),
  };
}

/** A manifest item for direct fact-level assertions. */
export function itemOf(
  text: string,
  over: Partial<Pick<ManifestItem, 'key' | 'lines' | 'textCut'>> = {},
): ManifestItem {
  return {
    key: over.key ?? 'E2',
    kind: 'FINDING',
    evidenceClass: 'SOURCE_OBSERVATION',
    refs: {},
    source: 'synthetic.log',
    lines: over.lines ?? [5, 5],
    text,
    textCut: over.textCut ?? false,
    attributes: {},
  } as ManifestItem;
}

/**
 * The final FakeProvider runner outcome of one claim against ONE FINDING item (E2) whose typed metadata can be overridden
 * (`occurrenceCount`, ...). The finding keeps its fixture identity; only the excerpt and the overridden fields change.
 */
export async function findingOutcome(
  excerpt: string,
  over: Record<string, unknown>,
  claim: string,
  key = 'E2',
): Promise<Outcome> {
  const snapshot = dimmEccSnapshot();
  const log = snapshot.logs[0];
  const first = log?.findings[0];
  if (log === undefined || first === undefined) throw new Error('fixture has no finding');
  const staged = {
    ...snapshot,
    logs: [
      {
        ...log,
        findings: [{ ...first, excerpt, ...over }, ...log.findings.slice(1)],
        testResults: [],
        unparsed: [],
      },
    ],
  };
  const output = validOutput({ observations: [{ text: claim, evidenceKeys: [key] }] });
  const record = await createAnalysisRunner({
    provider: new FakeProvider([completed(output)]),
    model: 'm',
    pricing: PRICING,
  }).run(staged as never, { syntheticDataDeclared: true } as never);
  return {
    status: record.validationStatus as string,
    codes: (record.validation?.issues ?? []).map((issue) => issue.code),
  };
}
