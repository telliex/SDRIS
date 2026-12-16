/**
 * AI-01R-F21-C1 WP-F: factual-status re-promotion protections. The tables iterate EVERY word of the status vocabularies the lexer actually uses
 * (`STATUS_VOCABULARY`), through every admission form, at three separate boundaries:
 *   B1 candidate eligibility (the lexer's own status of the candidate),
 *   B2 typed-fact admission (the fact layer's decision),
 *   B3 the final FakeProvider runner outcome.
 * Deleting a word from a vocabulary, or re-promoting a non-eligible candidate on any route, must fail at B3 as well as at the helper boundaries.
 *
 * Reachability (documented, not tested through the runner): `STATUS_VOCABULARY.negator` and `.valueNegation` feed only `negatesText`, which has
 * no caller in the repository (F21-C1 preflight: `grep negatesText` finds its definition only). They cannot influence any candidate, fact or runner
 * outcome, so no end-to-end assertion is made for them; `unavailable` already contains every `valueNegation` word.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { factsOfItem } from '../../domain/facts';
import { STATUS_VOCABULARY as V, scanMeasurements } from '../../domain/measurements';
import { admitsReading } from '../../domain/reading-admission';
import { classifyRow, splitRows } from '../../domain/source-structure';
import { itemOf, outcome, rows } from '../../testing/grounding-harness';

const SEL = (event: string) => `7A | 2026-12-13 | 07:16:00 | PS1 | ${event} | Asserted`;
const FORMS: Readonly<Record<string, (w: string) => string>> = {
  before: (w) => `${w} measured voltage 24 V.`,
  after: (w) => `Measured voltage 24 V ${w}.`,
  afterSupported: (w) => `Measured voltage 24 V was ${w} recorded.`,
  terse: (w) => `${w} voltage 24 V`,
  assignmentTail: (w) => `Voltage: 24 V (${w} measured)`,
  assignmentHead: (w) => `${w} voltage: 24 V`,
  pipeTail: (w) => `Voltage | 24 V | ${w}`,
  pipeHead: (w) => `Voltage | ${w} | 24 V`,
  selTail: (w) => SEL(`Voltage reading 24 V ${w}`),
  selHead: (w) => SEL(`${w} voltage reading 24 V`),
};
const ALL = Object.keys(FORMS);
/** A quantifier negator (`no`, `none`, `without`...) negates only with a support word after it. */
const QUANTIFIER_FORMS = ALL.filter((f) => f !== 'after' && f !== 'selTail');

/** B1: the lexer's candidate for 24, as extracted from the readable region of the row. */
function b1Affirmed(row: string): boolean {
  for (const r of splitRows(`L5: ${row}`))
    for (const region of classifyRow(r.text, r.start).regions) {
      if (region.role === 'METADATA') continue;
      for (const m of scanMeasurements(region.text).measurements)
        if (
          m.value === '24' &&
          m.eligibility.state === 'ELIGIBLE' &&
          (m.role === 'READING' ||
            (m.role === 'UNKNOWN' &&
              admitsReading({ text: region.text, span: m.span, unit: m.unit })))
        )
          return true;
    }
  return false;
}
/** B2: an ADMITTED READING fact for 24. */
const b2Affirmed = (row: string): boolean =>
  factsOfItem(itemOf(`L5: ${row}`)).facts.some(
    (f) => f.value === '24' && f.admission === 'ADMITTED' && f.role === 'READING',
  );
/** B3: the runner accepts `Measured voltage 24 V.` against the row. */
const b3Affirmed = async (row: string): Promise<boolean> =>
  (await outcome(rows(`L5: ${row}`), 'Measured voltage 24 V.')).status === 'VALID';

/** All three boundaries are evaluated (no short-circuit), so a failure names every boundary at which the rule is observable. */
async function expectAt(row: string, affirmed: boolean, label: string): Promise<void> {
  const wrong: string[] = [];
  if (b1Affirmed(row) !== affirmed) wrong.push('B1');
  if (b2Affirmed(row) !== affirmed) wrong.push('B2');
  if ((await b3Affirmed(row)) !== affirmed) wrong.push('B3');
  assert.deepEqual(
    wrong,
    [],
    `boundaries ${wrong.join('+')} disagree with expected ${affirmed ? 'admitted' : 'withheld'}: ${label} | ${row}`,
  );
}

/**
 * The vocabularies as PINNED here, independent of the production arrays: a table that iterated `STATUS_VOCABULARY` itself would lose a word
 * together with the production list and could never notice its deletion. `the pinned lists equal the production lists` below makes any change
 * to a production vocabulary an explicit, reviewed change of this file.
 */
const PINNED = {
  negationWord: [
    'not',
    'no',
    'never',
    'without',
    'cannot',
    'unable',
    'neither',
    'nor',
    'none',
    'nothing',
    'nobody',
  ],
  quantifierNegator: ['no', 'none', 'nothing', 'nobody', 'neither', 'nor', 'without'],
  unavailable: [
    'unavailable',
    'unknown',
    'missing',
    'invalid',
    'unreadable',
    'undetermined',
    'unmeasured',
    'unmeasurable',
    'unobserved',
    'rejected',
    'discarded',
    'ignored',
    'bogus',
    'corrupt',
    'corrupted',
    'erroneous',
  ],
  hypothetical: [
    'hypothetical',
    'hypothetically',
    'assumed',
    'presumed',
    'simulated',
    'simulation',
    'emulated',
    'mock',
    'mocked',
    'fake',
    'dummy',
    'placeholder',
    'example',
    'illustrative',
    'would',
    'if',
    'suppose',
  ],
  estimated: [
    'estimated',
    'estimate',
    'predicted',
    'forecast',
    'projected',
    'extrapolated',
    'inferred',
    'guessed',
    'approximated',
  ],
  preposition: [
    'at',
    'with',
    'without',
    'under',
    'for',
    'in',
    'on',
    'during',
    'from',
    'after',
    'before',
    'near',
    'via',
    'across',
    'than',
    'of',
    'by',
    'per',
    'within',
    'around',
  ],
  supportWord: [
    'measured',
    'observed',
    'read',
    'reading',
    'recorded',
    'reported',
    'available',
    'valid',
    'real',
    'actual',
    'confirmed',
    'verified',
    'detected',
    'taken',
    'obtained',
    'captured',
    'logged',
  ],
} as const;
const STRONG = PINNED.negationWord.filter(
  (w) => !(PINNED.quantifierNegator as readonly string[]).includes(w),
);
const STATUS_FAMILY: readonly (readonly [string, readonly string[]])[] = [
  ['negation (not, never, cannot, unable)', STRONG],
  ['unavailable', PINNED.unavailable],
  ['hypothetical', PINNED.hypothetical],
  ['estimated', PINNED.estimated],
];

test('F21 WP-F: the pinned lists equal the production vocabularies (no word is added or removed unreviewed)', () => {
  for (const key of Object.keys(PINNED) as (keyof typeof PINNED)[])
    assert.deepEqual([...V[key]].sort(), [...PINNED[key]].sort(), key);
  assert.deepEqual([...STRONG].sort(), ['cannot', 'never', 'not', 'unable']);
  for (const word of PINNED.quantifierNegator)
    assert.ok(PINNED.negationWord.includes(word as never), word);
  for (const word of V.valueNegation) assert.ok(PINNED.unavailable.includes(word as never), word);
});

for (const [family, words] of STATUS_FAMILY)
  test(`F21 WP-F: every ${family} word withholds the reading in every admission form (B1, B2, B3)`, async () => {
    for (const word of words)
      for (const form of ALL)
        await expectAt(
          (FORMS[form] as (w: string) => string)(word),
          false,
          `${family}:${word}:${form}`,
        );
  });

test('F21 WP-F: every quantifier negator withholds the reading wherever a support word follows it (B1, B2, B3)', async () => {
  for (const word of PINNED.quantifierNegator)
    for (const form of QUANTIFIER_FORMS)
      await expectAt(
        (FORMS[form] as (w: string) => string)(word),
        false,
        `quantifier:${word}:${form}`,
      );
  // without a support word a quantifier is a count of nothing about the value (`with no errors`), so the reading stays admitted
  for (const word of PINNED.quantifierNegator)
    for (const form of ['after', 'selTail'])
      await expectAt(
        (FORMS[form] as (w: string) => string)(word),
        true,
        `quantifier-control:${word}:${form}`,
      );
});

test('F21 WP-F: every support word makes a following quantifier negator bind to the value (B1, B2, B3)', async () => {
  for (const word of PINNED.supportWord)
    await expectAt(`Measured voltage 24 V with no ${word} data.`, false, `support:${word}`);
  // without a support word the same shape is a prepositional phrase and does not negate
  await expectAt('Measured voltage 24 V with no load.', true, 'support-control');
});

test('F21 WP-F: every preposition keeps a negator inside its phrase from negating the value (B1, B2, B3)', async () => {
  for (const word of PINNED.preposition)
    // `without` is itself a negation word, so it negates whatever follows; every other preposition protects the `no` after it
    await expectAt(
      `${word} no load measured voltage 24 V.`,
      word !== 'without',
      `preposition:${word}`,
    );
  // the word is decisive: a leading non-preposition makes the same negator bind to the value
  await expectAt('load no load measured voltage 24 V.', false, 'preposition-control');
});

test('F21 WP-F: positive controls with unrelated nearby status words stay admitted (B1, B2, B3)', async () => {
  for (const row of [
    'The fan was not stopped. Measured voltage 24 V.',
    'Measured voltage 24 V at no load.',
    'Measured voltage 24 V, estimated current 3 A.',
    'Measured voltage 24 V. The display was not reviewed.',
    'Voltage: 24 V',
    'Voltage | 24 V | trace',
    'voltage 24 V',
    'Measured voltage 24 V.',
    SEL('Voltage measured 24 V'),
  ])
    await expectAt(row, true, 'control');
});

const RETRACTIONS = [
  'invalid',
  'rejected',
  'unavailable',
  'withdrawn',
  'retracted',
  'discarded',
  'unreliable',
  'inaccurate',
  'incorrect',
  'not valid',
  'not measured',
];
test('F21 WP-F: a retraction withholds a reading admitted through ANY route, in the same row and in the next row (B1, B2, B3)', async () => {
  for (const word of RETRACTIONS) {
    for (const row of [
      `Measured voltage 24 V. The reading was ${word}.`,
      `Voltage: 24 V. The reading was ${word}.`,
      `voltage 24 V. The reading was ${word}.`,
    ])
      await expectAt(row, false, `retraction:${word}`);
    // next row: B2 and B3 (the lexer region is the row itself)
    const text = `L5: Voltage: 24 V.\nL6: The display was reviewed.\nL7: The reading was ${word}.`;
    assert.equal(
      factsOfItem(itemOf(text)).facts.some((f) => f.value === '24' && f.admission === 'ADMITTED'),
      false,
      `next-row:${word}`,
    );
    assert.equal(
      (await outcome(rows(text), 'Measured voltage 24 V.')).status,
      'REJECTED',
      `next-row:${word}`,
    );
  }
});

test('F21 WP-F: no route re-promotes a non-eligible candidate: every non-affirmed row yields no ADMITTED fact of any role', () => {
  for (const [, words] of STATUS_FAMILY)
    for (const word of words)
      for (const form of ALL) {
        const facts = factsOfItem(
          itemOf(`L5: ${(FORMS[form] as (w: string) => string)(word)}`),
        ).facts;
        for (const f of facts.filter((x) => x.value === '24' && x.role === 'READING'))
          assert.notEqual(f.admission, 'ADMITTED', `${word}:${form}`);
      }
});
