import type { TestStage } from '../types';

/**
 * IST / SAT summary lines. Results are captured only as the log states them (upper-case PASS / FAIL tokens), so a
 * kernel line that merely contains the word "failed" is never mistaken for a test result.
 */
export interface SummaryResultLine {
  readonly testName: string;
  readonly result: 'PASS' | 'FAIL';
  readonly scope: 'TEST' | 'OVERALL';
}

const TOKEN = '(PASS|FAIL|PASSED|FAILED)';
const BRACKET = new RegExp(`^\\s*\\[${TOKEN}\\]\\s+(.{2,80}?)\\s*$`);
const SEPARATED = new RegExp(
  `^\\s*([A-Za-z0-9][A-Za-z0-9_.\\-/ ]{1,60}?)\\s*(?:[:=]|\\.{2,}|\\s-{1,2}\\s)\\s*${TOKEN}\\s*$`,
);
const OVERALL = new RegExp(
  `^\\W*(?:overall|final|summary|test)\\s*(?:result|status)?\\s*[:=]\\s*${TOKEN}\\s*$`,
  'i',
);

const asResult = (token: string): 'PASS' | 'FAIL' =>
  token.toUpperCase().startsWith('PASS') ? 'PASS' : 'FAIL';

export function parseSummaryLine(line: string): SummaryResultLine | null {
  if (line.length > 400 || line.includes('|')) return null;
  const overall = OVERALL.exec(line);
  if (overall?.[1] !== undefined && /^(?:PASS|FAIL|PASSED|FAILED)$/.test(overall[1])) {
    return { testName: 'OVERALL', result: asResult(overall[1]), scope: 'OVERALL' };
  }
  const bracket = BRACKET.exec(line);
  if (bracket?.[1] !== undefined && bracket[2] !== undefined) {
    return { testName: bracket[2].trim(), result: asResult(bracket[1]), scope: 'TEST' };
  }
  const separated = SEPARATED.exec(line);
  if (separated?.[1] !== undefined && separated[2] !== undefined) {
    return { testName: separated[1].trim(), result: asResult(separated[2]), scope: 'TEST' };
  }
  return null;
}

/** A line that opens an IST or SAT section: `=== IST Summary ===`, `Stage: SAT`. */
export function parseStageHeader(line: string): TestStage | null {
  const match =
    /^\W*(?:stage\s*[:=]\s*)?\b(IST|SAT)\b(?:\s+(?:summary|results?|report|test|run|log)\b.*)?\W*$/i.exec(
      line,
    );
  if (match?.[1] === undefined) return null;
  return match[1].toUpperCase() === 'IST' ? 'IST' : 'SAT';
}

export interface TestClassification {
  readonly category: 'CPU' | 'MEMORY' | 'STORAGE' | 'NETWORK_PCIE' | 'POWER' | 'OTHER';
  /** MEDIUM when the name carries a component keyword, HIGH (about the fact only) when it does not. */
  readonly matched: boolean;
}

/** Component class suggested by a test's name. A name is a hint about intent, never an identification. */
export function classifyTestName(name: string): TestClassification {
  const n = name.toLowerCase();
  if (/mem|dimm|ram|ecc/.test(n)) return { category: 'MEMORY', matched: true };
  if (/nvme|ssd|disk|storage|fio|drive|smart/.test(n))
    return { category: 'STORAGE', matched: true };
  if (/nic|network|pcie|pci|eth|link|lan/.test(n))
    return { category: 'NETWORK_PCIE', matched: true };
  if (/psu|power|voltage/.test(n)) return { category: 'POWER', matched: true };
  if (/cpu|stress|processor|thermal/.test(n)) return { category: 'CPU', matched: true };
  return { category: 'OTHER', matched: false };
}
