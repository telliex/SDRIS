export const COMPONENT_CLASSES = [
  'MEMORY',
  'STORAGE',
  'PCIE',
  'NETWORK',
  'POWER',
  'CPU',
  'FIRMWARE',
  'THERMAL',
  'SOFTWARE',
  'UNDETERMINED',
] as const;
export type ComponentClass = (typeof COMPONENT_CLASSES)[number];

export interface AnalysisObservation {
  readonly text: string;
  readonly evidenceKeys: readonly string[];
}
export interface AnalysisHypothesis {
  readonly title: string;
  readonly reasoning: string;
  readonly supportingKeys: readonly string[];
  readonly contradictingKeys: readonly string[];
  readonly plausibility: 'LOW' | 'MEDIUM';
  readonly componentClass: ComponentClass;
  readonly limitations: readonly string[];
}
export interface AnalysisCheck {
  readonly check: string;
  readonly purpose: string;
  readonly hypothesisIndexes: readonly number[];
}
export interface AnalysisMissingEvidence {
  readonly description: string;
  readonly reason: string;
}
export interface AnalysisOutput {
  readonly outcome: 'ANALYSIS' | 'INSUFFICIENT_EVIDENCE';
  readonly summary: string;
  readonly observations: readonly AnalysisObservation[];
  readonly hypotheses: readonly AnalysisHypothesis[];
  readonly suggestedChecks: readonly AnalysisCheck[];
  readonly missingEvidence: readonly AnalysisMissingEvidence[];
  readonly limitations: readonly string[];
}

const KEY_ITEM = { type: 'string', pattern: '^E[0-9]{1,3}$' } as const;
const KEYS = (min: number) => ({ type: 'array', minItems: min, maxItems: 8, items: KEY_ITEM });
const STRING = { type: 'string' } as const;

/**
 * The strict structured-output schema sent to the provider (`sdris.ai-analysis-output/1`). It uses only keywords the OpenAI
 * Structured Outputs documentation lists as supported (every property required, `additionalProperties: false`, enum,
 * pattern, minItems/maxItems, minimum/maximum). String lengths are NOT in the schema (min/maxLength are not listed as
 * supported); the application validator enforces them.
 */
export const OUTPUT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'outcome',
    'summary',
    'observations',
    'hypotheses',
    'suggestedChecks',
    'missingEvidence',
    'limitations',
  ],
  properties: {
    outcome: { type: 'string', enum: ['ANALYSIS', 'INSUFFICIENT_EVIDENCE'] },
    summary: STRING,
    observations: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'evidenceKeys'],
        properties: { text: STRING, evidenceKeys: KEYS(1) },
      },
    },
    hypotheses: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'title',
          'reasoning',
          'supportingKeys',
          'contradictingKeys',
          'plausibility',
          'componentClass',
          'limitations',
        ],
        properties: {
          title: STRING,
          reasoning: STRING,
          supportingKeys: KEYS(1),
          contradictingKeys: KEYS(0),
          plausibility: { type: 'string', enum: ['LOW', 'MEDIUM'] },
          componentClass: { type: 'string', enum: [...COMPONENT_CLASSES] },
          limitations: { type: 'array', maxItems: 5, items: STRING },
        },
      },
    },
    suggestedChecks: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['check', 'purpose', 'hypothesisIndexes'],
        properties: {
          check: STRING,
          purpose: STRING,
          hypothesisIndexes: {
            type: 'array',
            maxItems: 5,
            items: { type: 'integer', minimum: 0, maximum: 4 },
          },
        },
      },
    },
    missingEvidence: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'reason'],
        properties: { description: STRING, reason: STRING },
      },
    },
    limitations: { type: 'array', minItems: 1, maxItems: 8, items: STRING },
  },
} as const;

export const OUTPUT_SCHEMA_NAME = 'sdris_ai_analysis_output_1';

export type IssueLevel = 'ERROR' | 'WARNING';
/** STRUCTURAL: shape and citations. GROUNDING: numbers and identities. SAFETY: certainty, authority and actions. QUALITY: advisory. */
export type IssueClass = 'STRUCTURAL' | 'GROUNDING' | 'SAFETY' | 'QUALITY';

export interface ValidationIssue {
  readonly id: string;
  readonly level: IssueLevel;
  readonly class: IssueClass;
  readonly code: string;
  readonly path: string;
  readonly detail: string;
}

export const MAX_LENGTHS = {
  summary: 800,
  observation: 600,
  title: 200,
  reasoning: 600,
  note: 300,
} as const;

const KEY_PATTERN = /^E[0-9]{1,3}$/;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export interface ParsedOutput {
  readonly output: AnalysisOutput | null;
  readonly issues: readonly ValidationIssue[];
}

/**
 * Parses and shape-checks the model's text against the strict schema and the length limits (V01). Citation counts are left
 * to V02/V03 so that "no citation" and "unknown citation" are reported as what they are.
 */
export function parseAnalysisOutput(text: string): ParsedOutput {
  const issues: ValidationIssue[] = [];
  const fail = (path: string, code: string, detail: string) =>
    issues.push({ id: 'V01', level: 'ERROR', class: 'STRUCTURAL', code, path, detail });

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail('$', 'INVALID_JSON', 'The output is not valid JSON.');
    return { output: null, issues };
  }
  if (!isRecord(value)) {
    fail('$', 'NOT_AN_OBJECT', 'The output is not a JSON object.');
    return { output: null, issues };
  }

  const exactKeys = (o: Record<string, unknown>, keys: readonly string[], path: string) => {
    for (const key of keys)
      if (!(key in o)) fail(`${path}.${key}`, 'MISSING_FIELD', 'Required field is missing.');
    for (const key of Object.keys(o))
      if (!keys.includes(key))
        fail(`${path}.${key}`, 'UNEXPECTED_FIELD', 'Field is not part of the schema.');
  };
  const str = (v: unknown, path: string, max: number): string => {
    if (typeof v !== 'string') {
      fail(path, 'WRONG_TYPE', 'Expected a string.');
      return '';
    }
    if (v.trim() === '') fail(path, 'EMPTY_STRING', 'The string is empty.');
    if (v.length > max) fail(path, 'TOO_LONG', `The string is longer than ${max} characters.`);
    return v;
  };
  const arr = (v: unknown, path: string, max: number): unknown[] => {
    if (!Array.isArray(v)) {
      fail(path, 'WRONG_TYPE', 'Expected an array.');
      return [];
    }
    if (v.length > max) fail(path, 'TOO_MANY_ITEMS', `The array has more than ${max} items.`);
    return v;
  };
  const keys = (v: unknown, path: string): string[] =>
    arr(v, path, 8).map((k, i) => {
      if (typeof k !== 'string' || !KEY_PATTERN.test(k)) {
        fail(`${path}[${i}]`, 'BAD_KEY_FORMAT', 'A citation key must look like E12.');
        return '';
      }
      return k;
    });
  const stringList = (v: unknown, path: string, max: number, min: number): string[] => {
    const list = arr(v, path, max).map((s, i) => str(s, `${path}[${i}]`, MAX_LENGTHS.note));
    if (list.length < min) fail(path, 'TOO_FEW_ITEMS', `At least ${min} item is required.`);
    return list;
  };
  const object = (
    v: unknown,
    path: string,
    fields: readonly string[],
  ): Record<string, unknown> | null => {
    if (!isRecord(v)) {
      fail(path, 'WRONG_TYPE', 'Expected an object.');
      return null;
    }
    exactKeys(v, fields, path);
    return v;
  };

  exactKeys(
    value,
    [
      'outcome',
      'summary',
      'observations',
      'hypotheses',
      'suggestedChecks',
      'missingEvidence',
      'limitations',
    ],
    '$',
  );
  const outcome = value.outcome;
  if (outcome !== 'ANALYSIS' && outcome !== 'INSUFFICIENT_EVIDENCE')
    fail('$.outcome', 'BAD_ENUM', 'outcome must be ANALYSIS or INSUFFICIENT_EVIDENCE.');
  const summary = str(value.summary, '$.summary', MAX_LENGTHS.summary);

  const observations = arr(value.observations, '$.observations', 12).flatMap((o, i) => {
    const p = `$.observations[${i}]`;
    const rec = object(o, p, ['text', 'evidenceKeys']);
    if (rec === null) return [];
    return [
      {
        text: str(rec.text, `${p}.text`, MAX_LENGTHS.observation),
        evidenceKeys: keys(rec.evidenceKeys, `${p}.evidenceKeys`),
      },
    ];
  });

  const hypotheses = arr(value.hypotheses, '$.hypotheses', 5).flatMap((h, i) => {
    const p = `$.hypotheses[${i}]`;
    const rec = object(h, p, [
      'title',
      'reasoning',
      'supportingKeys',
      'contradictingKeys',
      'plausibility',
      'componentClass',
      'limitations',
    ]);
    if (rec === null) return [];
    if (rec.plausibility !== 'LOW' && rec.plausibility !== 'MEDIUM')
      fail(`${p}.plausibility`, 'BAD_ENUM', 'plausibility must be LOW or MEDIUM.');
    if (!(COMPONENT_CLASSES as readonly unknown[]).includes(rec.componentClass))
      fail(`${p}.componentClass`, 'BAD_ENUM', 'componentClass is not an allowed value.');
    return [
      {
        title: str(rec.title, `${p}.title`, MAX_LENGTHS.title),
        reasoning: str(rec.reasoning, `${p}.reasoning`, MAX_LENGTHS.reasoning),
        supportingKeys: keys(rec.supportingKeys, `${p}.supportingKeys`),
        contradictingKeys: keys(rec.contradictingKeys, `${p}.contradictingKeys`),
        plausibility: rec.plausibility as 'LOW' | 'MEDIUM',
        componentClass: rec.componentClass as ComponentClass,
        limitations: stringList(rec.limitations, `${p}.limitations`, 5, 0),
      },
    ];
  });

  const suggestedChecks = arr(value.suggestedChecks, '$.suggestedChecks', 8).flatMap((c, i) => {
    const p = `$.suggestedChecks[${i}]`;
    const rec = object(c, p, ['check', 'purpose', 'hypothesisIndexes']);
    if (rec === null) return [];
    const indexes = arr(rec.hypothesisIndexes, `${p}.hypothesisIndexes`, 5).map((n, j) => {
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 4) {
        fail(`${p}.hypothesisIndexes[${j}]`, 'BAD_INTEGER', 'Expected an integer from 0 to 4.');
        return -1;
      }
      return n;
    });
    return [
      {
        check: str(rec.check, `${p}.check`, MAX_LENGTHS.note),
        purpose: str(rec.purpose, `${p}.purpose`, MAX_LENGTHS.note),
        hypothesisIndexes: indexes,
      },
    ];
  });

  const missingEvidence = arr(value.missingEvidence, '$.missingEvidence', 8).flatMap((m, i) => {
    const p = `$.missingEvidence[${i}]`;
    const rec = object(m, p, ['description', 'reason']);
    if (rec === null) return [];
    return [
      {
        description: str(rec.description, `${p}.description`, MAX_LENGTHS.note),
        reason: str(rec.reason, `${p}.reason`, MAX_LENGTHS.note),
      },
    ];
  });

  const limitations = stringList(value.limitations, '$.limitations', 8, 1);

  if (issues.length > 0) return { output: null, issues };
  return {
    output: {
      outcome: outcome as AnalysisOutput['outcome'],
      summary,
      observations,
      hypotheses,
      suggestedChecks,
      missingEvidence,
      limitations,
    },
    issues,
  };
}
