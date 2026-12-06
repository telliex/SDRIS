import { excerptOf } from './excerpt';
import type {
  FindingCategory,
  FindingConfidence,
  FindingDraftData,
  FindingLocation,
  FindingOrigin,
  FindingSeverity,
  LogLine,
} from '../types';

/** One deterministic rule: a pattern over a single line plus the interpretation it licenses. */
export interface LineRule {
  readonly id: string;
  readonly origin: FindingOrigin;
  readonly pattern: RegExp;
  /** Optional second condition that the line must also satisfy (keeps patterns simple and linear). */
  readonly also?: RegExp;
  /** The line must NOT satisfy this (for example "correctable" must not match "uncorrectable"). */
  readonly not?: RegExp;
  readonly category: FindingCategory;
  readonly subcategory: string;
  readonly severity: FindingSeverity;
  readonly confidence: FindingConfidence;
  /** Severity once this many lines were grouped (repetition raises concern, never certainty). */
  readonly escalateAt?: { readonly count: number; readonly severity: FindingSeverity };
  readonly describe: (line: string, match: RegExpExecArray) => string;
  readonly location?: (line: string, match: RegExpExecArray) => FindingLocation | null;
  readonly limitations: readonly string[];
}

export function matchRule(rule: LineRule, text: string): RegExpExecArray | null {
  const match = rule.pattern.exec(text);
  if (match === null) return null;
  if (rule.also !== undefined && !rule.also.test(text)) return null;
  if (rule.not !== undefined && rule.not.test(text)) return null;
  return match;
}

interface Group {
  readonly rule: LineRule;
  readonly location: FindingLocation | null;
  readonly description: string;
  readonly lines: LogLine[];
}

/**
 * Collects the rule matches of one log into findings. Matching lines of the same rule and the same location are
 * grouped into one finding, so a flood of identical lines is one draft with an occurrence count, not hundreds.
 */
export class FindingCollector {
  private readonly groups = new Map<string, Group>();

  /** Number of finding drafts collected so far (one per rule and location). */
  get size(): number {
    return this.groups.size;
  }

  add(rule: LineRule, line: LogLine, match: RegExpExecArray): void {
    const location = rule.location?.(line.text, match) ?? null;
    const key = `${rule.id}\u0000${location?.kind ?? ''}\u0000${location?.label ?? ''}`;
    const existing = this.groups.get(key);
    if (existing !== undefined) {
      existing.lines.push(line);
      return;
    }
    this.groups.set(key, {
      rule,
      location,
      description: rule.describe(line.text, match),
      lines: [line],
    });
  }

  findings(): FindingDraftData[] {
    return [...this.groups.values()]
      .map((group): FindingDraftData => {
        const { rule } = group;
        const severity =
          rule.escalateAt !== undefined && group.lines.length >= rule.escalateAt.count
            ? rule.escalateAt.severity
            : rule.severity;
        const repeated =
          group.lines.length > 1 ? ` (${group.lines.length} matching lines in this source)` : '';
        return {
          ruleId: rule.id,
          origin: rule.origin,
          category: rule.category,
          subcategory: rule.subcategory,
          severity,
          confidence: rule.confidence,
          description: `${group.description}${repeated}`,
          location: group.location,
          occurrenceCount: group.lines.length,
          evidence: excerptOf(group.lines),
          limitations: rule.limitations,
        };
      })
      .sort((a, b) => a.evidence.lineStart - b.evidence.lineStart);
  }
}
