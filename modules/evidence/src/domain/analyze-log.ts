import { DEFAULT_IMPORT_LIMITS, ImportRejectedError } from './import-errors';
import { DMESG_LINE, DMESG_RULES } from './parsers/dmesg';
import { cleanForDisplay, excerptOf } from './parsers/excerpt';
import { FindingCollector, matchRule, type LineRule } from './parsers/rule-engine';
import { SEL_RULES, parseSelRow } from './parsers/sel';
import { classifyTestName, parseStageHeader, parseSummaryLine } from './parsers/test-summary';
import {
  MAX_ANALYZED_LINE,
  type FindingDraftData,
  type FindingOrigin,
  type LogAnalysis,
  type LogLine,
  type ParsedTestResultData,
  type TestStage,
  type UnparsedSection,
} from './types';

const firstRule = (rules: readonly LineRule[], text: string) => {
  for (const rule of rules) {
    const match = matchRule(rule, text);
    if (match !== null) return { rule, match };
  }
  return null;
};

/**
 * Yields the lines of `text` one at a time: CRLF, CR and LF each end a line (a CRLF pair is one terminator), the 1-based number of
 * a line is its position in the source, and a terminator at the very end yields a final empty line, exactly like
 * `text.split(/\r\n|\r|\n/)`. Nothing is allocated for lines that were not asked for, so a caller can stop early.
 */
export function* iterateLines(text: string): Generator<LogLine, void, undefined> {
  const length = text.length;
  let start = 0;
  let number = 1;
  for (;;) {
    let end = start;
    while (end < length) {
      const c = text.charCodeAt(end);
      if (c === 10 || c === 13) break;
      end += 1;
    }
    yield { number, text: text.slice(start, end) };
    if (end >= length) return;
    start = end + (text.charCodeAt(end) === 13 && text.charCodeAt(end + 1) === 10 ? 2 : 1);
    number += 1;
  }
}

/** All lines at once. Unbounded: the analyzer itself uses {@link iterateLines} and a line ceiling; this is for small inputs. */
export function splitLines(text: string): LogLine[] {
  return [...iterateLines(text)];
}

const empty = (unparsed: UnparsedSection[], lineCount = 0): LogAnalysis => ({
  lineCount,
  recognizedLineCount: 0,
  detectedKinds: [],
  testResults: [],
  findings: [],
  unparsed,
});

/**
 * Deterministic analysis of one log: SEL rows, kernel-log lines and IST/SAT summary lines are recognised by pattern,
 * everything else is counted and, when nothing at all is recognised, recorded as an unparsed section. The function
 * never throws on content: binary, empty, oversized-line and unknown inputs produce an explicit unparsed record.
 * The text is only ever matched against fixed patterns; nothing in it can change what the analysis does.
 */
export function analyzeLog(
  content: Uint8Array | string,
  options: { readonly recordBudget?: number; readonly maxLines?: number } = {},
): LogAnalysis {
  // The whole bounded input is checked: a NUL anywhere would be rejected by PostgreSQL text columns later.
  const hasNul = typeof content === 'string' ? content.includes('\u0000') : content.includes(0);
  if (hasNul) {
    return empty([
      {
        reason: 'BINARY_CONTENT',
        lineStart: 0,
        lineEnd: 0,
        excerpt: 'The content contains NUL bytes and was not interpreted as text.',
      },
    ]);
  }
  const text = typeof content === 'string' ? content : new TextDecoder('utf-8').decode(content);
  if (text.trim() === '') {
    return empty([{ reason: 'EMPTY_CONTENT', lineStart: 0, lineEnd: 0, excerpt: '' }]);
  }

  const budget = options.recordBudget ?? Number.POSITIVE_INFINITY;
  const maxLines = options.maxLines ?? DEFAULT_IMPORT_LIMITS.maxLinesPerLog;
  // For the NO_RECOGNIZED_CONTENT record only: the first non-blank lines and the last non-blank line number.
  const sample: LogLine[] = [];
  let lastNonBlank = 0;
  let lineCount = 0;
  const collector = new FindingCollector();
  const testResults: ParsedTestResultData[] = [];
  const testFindings: FindingDraftData[] = [];
  const unparsed: UnparsedSection[] = [];
  const kinds = new Set<FindingOrigin>();
  let recognized = 0;
  let stage: TestStage = 'UNKNOWN';

  // Derived records this log would persist: results, unparsed sections, and per finding the draft plus its evidence reference.
  const derived = (): number =>
    testResults.length + unparsed.length + 2 * (testFindings.length + collector.size);

  for (const line of iterateLines(text)) {
    lineCount = line.number;
    if (line.number > maxLines) {
      throw new ImportRejectedError(
        'ANALYSIS_TOO_LARGE',
        `The log has more than ${maxLines} lines. Split it or remove the repetitive lines; nothing was imported.`,
      );
    }
    if (line.text.trim() === '') continue;
    lastNonBlank = line.number;
    if (sample.length < 3) sample.push(line);
    if (derived() > budget) {
      throw new ImportRejectedError(
        'ANALYSIS_TOO_LARGE',
        `The log would produce more than ${budget} derived records (test results, findings, evidence references and unparsed sections). ` +
          'Split it or remove the repetitive lines; nothing was imported.',
      );
    }
    if (line.text.length > MAX_ANALYZED_LINE) {
      unparsed.push({
        reason: 'LINE_TOO_LONG',
        lineStart: line.number,
        lineEnd: line.number,
        excerpt: cleanForDisplay(line.text),
      });
      continue;
    }

    const header = parseStageHeader(line.text);
    if (header !== null) {
      stage = header;
      recognized += 1;
      kinds.add('TEST_SUMMARY');
      continue;
    }

    const sel = parseSelRow(line.text);
    if (sel !== null) {
      recognized += 1;
      kinds.add('SEL');
      if (/deassert/i.test(sel.direction)) continue;
      const hit = firstRule(SEL_RULES, line.text);
      if (hit === null) {
        unparsed.push({
          reason: 'UNCLASSIFIED_SEL_EVENT',
          lineStart: line.number,
          lineEnd: line.number,
          excerpt: cleanForDisplay(line.text),
        });
      } else collector.add(hit.rule, line, hit.match);
      continue;
    }

    // An explicit IST/SAT summary line is a test execution result: it is read before the broad kernel-message rules, so a
    // line such as `power supply: FAIL` is never swallowed by a diagnostic pattern. Genuine kernel text does not have this shape.
    const summary = parseSummaryLine(line.text);
    if (summary !== null) {
      recognized += 1;
      kinds.add('TEST_SUMMARY');
      const evidence = excerptOf([line]);
      testResults.push({ stage, ...summary, evidence });
      if (summary.result === 'FAIL') {
        const hint = summary.scope === 'OVERALL' ? null : classifyTestName(summary.testName);
        const stageLabel = stage === 'UNKNOWN' ? 'The log' : `The ${stage} summary`;
        testFindings.push({
          ruleId: summary.scope === 'OVERALL' ? 'summary.overall-fail' : 'summary.test-fail',
          origin: 'TEST_SUMMARY',
          category: hint?.category ?? 'OTHER',
          subcategory: summary.scope === 'OVERALL' ? 'OVERALL_TEST_FAIL' : 'TEST_FAILURE',
          severity: 'MAJOR',
          confidence: hint?.matched === true ? 'MEDIUM' : 'HIGH',
          description:
            summary.scope === 'OVERALL'
              ? `${stageLabel} reports an overall FAIL`
              : `${stageLabel} reports test "${cleanForDisplay(summary.testName)}" as FAIL`,
          location: null,
          occurrenceCount: 1,
          evidence,
          limitations: [
            'This is the result as written in the log; the official PASS/FAIL belongs to the manufacturing test system.',
            ...(hint?.matched === true
              ? ['The component class is inferred from the test name and is not an identification.']
              : []),
          ],
        });
      }
      continue;
    }

    const kernel = firstRule(DMESG_RULES, line.text);
    if (kernel !== null) {
      recognized += 1;
      kinds.add('DMESG');
      collector.add(kernel.rule, line, kernel.match);
      continue;
    }
    if (DMESG_LINE.test(line.text)) {
      recognized += 1;
      kinds.add('DMESG');
      continue;
    }
  }

  if (derived() > budget) {
    throw new ImportRejectedError(
      'ANALYSIS_TOO_LARGE',
      `The log would produce more than ${budget} derived records (test results, findings, evidence references and unparsed sections). ` +
        'Split it or remove the repetitive lines; nothing was imported.',
    );
  }

  if (recognized === 0 && unparsed.length === 0) {
    unparsed.push({
      reason: 'NO_RECOGNIZED_CONTENT',
      lineStart: sample[0]?.number ?? 1,
      lineEnd: lastNonBlank || 1,
      excerpt: excerptOf(sample).excerpt,
    });
  }

  const findings = [...collector.findings(), ...testFindings].sort(
    (a, b) => a.evidence.lineStart - b.evidence.lineStart,
  );
  return {
    lineCount,
    recognizedLineCount: recognized,
    detectedKinds: [...kinds].sort(),
    testResults,
    findings,
    unparsed,
  };
}
