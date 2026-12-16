/**
 * Revisions recorded with every analysis. Each is pinned by a fingerprint test: changing the text behind a revision
 * without bumping it fails `revisions.spec.ts`, so a stored result always names the exact prompt, schema and rules used.
 *
 * History: AI-01 (commit c147337) used prompt `/1`, manifest `/1`, record `/1`, validation `/1`, output `/1`. AI-01R moved
 * prompt, manifest, record and validation to `/2` (evidence classes, withheld identifiers, cost, rejected-output isolation).
 * AI-01R-F1 changed the output schema (catalog actions, constrained hypothesis status, required uncertainty), the prompt, the
 * validation rules (output screening, measurement units, cited-evidence checks, prose safety) and the record (provenance,
 * approved checks, authority, nullable fingerprints), so each of those moved again: output `/2`, prompt `/3`, validation `/3`,
 * record `/3`. AI-01R-F2 moved the manifest (no snapshot fingerprint inside it) to `/3`, and the record (catalog-owned approved
 * checks, separate untrusted rationales, provenance fields, projection fingerprint), prompt and validation rules to `/4`. The
 * output schema stays `/2`. AI-01R-F3 moved the record to `/5` (simulated-only provenance, withheld rejected output has no digest, safe
 * fallback fields), the manifest to `/4` (screening is part of its contract) and the validation rules to `/5` (measurement grounding
 * only from source content); the prompt and the output schema are unchanged. AI-01R-F4 moved the record to `/6` (`cost.maxPossibleUsd`
 * is renamed `estimatedExposureUsd`: an estimate, not a billing cap), the manifest to `/5` (no raw artifact hash in `refs`) and the
 * validation rules to `/6` (batch metadata and counts never ground a measurement). AI-01R-F5 moved the validation rules to `/7`
 * (a SEL record id, date, time and sensor number, and every parser row ordinal, never ground a measurement). The record, manifest,
 * prompt and output schema are unchanged: ownership of the snapshot, the output-schema read and the cost-ledger bounds change
 * behaviour, not any published shape. AI-01R-F6 moved the validation rules to `/8`: a SEL row is recognised from its structure in any
 * item (an unparsed section included) and loses only its id, date, time and sensor number; every other numeric cell, including the
 * leading cell of a non-SEL pipe-delimited line, is evidence again (F5 had stripped it). The record, manifest, prompt and output schema
 * are unchanged: the snapshot projection, the pricing read and the screening rule change behaviour, not any published shape.
 * AI-01R-F7 moved the validation rules to `/9`: a value the evidence gives only as a threshold cannot ground an observation (roles are
 * read before and after the number), the first four fields of any SEL-like row (damaged clock included) are metadata, and tokens of a
 * supported family are screened when fragmented into chunks of any size. Snapshot validation rejects array holes (`SPARSE_ARRAY_HOLE`)
 * and reads only declared members. AI-01R-F8 moved validation to `/10`: quantity roles and source spans are kept separate,
 * and ambiguous SEL alignment withholds the row from measurement grounding. F9 moved validation to `/11` to preserve attached
 * measurement signs and assignment roles, and to exclude SEL metadata when leading identity fields shift. F10 moved validation to `/12`: a sign written apart from its number
 * is a unary sign after a quantity label (otherwise the candidate is withheld), a hyphenated part or inventory identifier is not a
 * reading, and a clock-shaped sensor field (damaged clock) withholds the SEL row. F11 moved validation to `/13` for original
 * signed spans, source-role eligibility across signed and unsigned forms, and wider recognition of shifted clocks. No published shape changes.
 * AI-01R-F12 moved validation to `/14`: a unary sign and its number are one candidate across whitespace, line breaks and brackets; an
 * ambiguous signed number in claim text is rejected (`AMBIGUOUS_SIGNED_QUANTITY`) instead of skipped; an identifier declared after
 * the quantity makes it source-ineligible; generic nouns such as hardware or component are identifier cues only with identifier
 * syntax; a masked clock in the sensor field is recognised structurally. No published shape changes.
 * AI-01R-F13 moved validation to `/15` (an internal grounding refactor, no published shape change): numbers are read as typed candidates
 * from the whole text (no clause is cut before a sign, its brackets and its digits are read), every numeric span has an explicit
 * disposition (quantity, non-measurement, ambiguous or unclassified) and nothing numeric is silently skipped, source eligibility is
 * tri-state and sticky (an identifier declared before or after the quantity, across a comma or bracket apposition, stays attached),
 * recognised identifiers (PCI addresses, MAC addresses, alphanumeric and hyphenated identifiers) never read as quantities, a range
 * end is its own quantity, and a SEL row is strict, suspect (withheld whole) or plain. Leading-empty and shifted SEL rows no longer
 * ground any reading. The record, manifest, prompt and output schema are unchanged.
 * AI-01R-F14 moved validation to `/16` (observable behaviour changes, no published shape change): every digit has one owner (a word-level
 * identifier or unsupported word owns all of its digits), an unsupported numeric expression (a sign character other than `+ - \u2212
 * \u2010 \u2011`, scientific notation, a quantity word or identifier glued to its number and unit) is one UNSUPPORTED candidate that
 * grounds nothing and is rejected in claim text with the NEW issue code `UNSUPPORTED_NUMERIC_SYNTAX`; an asserted count, and any number
 * in an observation, needs evidence whatever its size (an ungrounded small number was `UNVERIFIED_NUMBER`, a warning); an identifier
 * declared after the quantity is recognised by a bounded structural frame, not a verb list; SEL rows with an empty clock are
 * quarantined, the Direction field never supplies a quantity, and a malformed record id no longer turns a SEL row into plain text.
 * AI-01R-F15 moved validation to `/17` (observable behaviour changes, no published shape change, no new issue code): a numeral is one
 * unsupported candidate in ORIGINAL coordinates when it is a digit-bearing compatibility grapheme (`¼`, `2²`, `①`), a non-ASCII numeral
 * or a fraction slash form, when its scientific notation is complete or incomplete (`24e+`, `24E`), or when its comma is not a valid
 * thousands grouping (`12,5`, `1,2345`); a COUNT claim is supported only by a COUNT entry (a typed `occurrenceCount` or an eligible
 * text count such as `errors: 12`), never by an UNKNOWN-role number, and a COUNT entry supports only a COUNT claim; a count is a
 * non-negative integer; a STRONG identifier noun anywhere in the same hard sentence, or an anaphoric declaration in the next
 * sentence, declares the quantity an identifier; a SEL row is suspect when several independent structural cues agree, so a damaged id
 * or date no longer turns it into plain text.
 * AI-01R-F16 moved validation to `/18` (observable behaviour changes, no published shape change, no new issue code or status): an
 * UNKNOWN-role source number becomes a READING only through a positive admission (an explicit measurement cue, a complete `Label:
 * Value` or `Label = Value` field, an aligned pipe cell, or a complete terse clause), never from a label alone, so `Voltage 24 V
 * appears in the inventory database` is not a reading; an identifier declaration that refers to, and carries no value of, the
 * quantity before it (the same sentence's successor or the next row of the same item) withholds that candidate, replacing the F15
 * pronoun whitelist, and the same value and unit presented as both a reading and an identifier in one item is withheld; an ASCII
 * fraction (`1/4`, `12/24`) is one unsupported lexeme and a slash date is a non-measurement; a digit-bearing grapheme that NFKC leaves
 * unchanged (a keycap, a digit plus a combining mark) is one unsupported lexeme covering its whole grapheme; and a SEL-shaped row is
 * suspect without depending on its date column (a missing date, `Unknown`, a long record id).
 *
 * /19 (AI-01R-F17) adds end-to-end numeric and Reading provenance: an assignment or a terse clause is a measurement only when its label is a
 * REGISTERED quantity that the unit measures (`Foo: 24 V`, `x = 24 V` and `Temperature: 24 V` are not); a negated cue, a negated label or a
 * negating neighbour cell grounds nothing; a fraction written with spaces or with U+2215, a ratio in words (`3 out of 4`), the operand a
 * fraction depends on (`3/4 of 8 GB`) and a slash date written with a unit are one unsupported lexeme; the sanitizer marks an invisible
 * character or a cut that touches a numeral with U+FFFD and the lexer treats that numeral, and every operand connected to it, as one
 * unsupported lexeme; RPM and IOPS are rates; and a SEL row with a placeholder date, an over-wide hexadecimal id or a lost date and clock is
 * suspect, while a row that only has the front of a SEL row supplies a reading only from a value alone in its own cell.
 *
 * /20 (AI-01R-F18) adds source and claim provenance: ONE label authority (`labels.ts`) decides every source route, so an explicit cue
 * (`Measured DTS 24 V`, `Measured Foo 24 V`) is held to the same registered quantity and unit as an assignment; a measurement carries a
 * candidate-bound factual status (negated, unavailable, rejected, hypothetical, simulated, estimated, predicted) and a status word that
 * belongs to it withholds it on every route, while a negator inside a prepositional phrase (`with no errors`, `at no load`) and a status
 * word in another clause or on the next field do not; source and claim text share one numeric grammar (spaces, brackets, signs, the
 * fraction and division slashes, hidden characters, the operand of `of`) and the claim is marked for hidden characters like the source;
 * the last clause of a row that ends in a cut marker grounds nothing; one gate admits every numeric role (reading, count, threshold,
 * reference, role-less, hexadecimal) from a SEL-shaped row, a damaged date is recognised whatever the record id, and a row that only has
 * the front of a SEL row grounds a value alone in its own cell, for every role (the F6 N5-B embedded count no longer grounds); a CLAIM
 * that asserts a grounded number with a negated, unavailable, hypothetical or estimated status is rejected as an unsupported quantity
 * role; and a numeric date in a factual observation or summary is an unsupported expression (AI-01 v1 does not validate factual
 * event-date assertions).
 *
 * /21 (AI-01R-F19) adds bounded grounding trust-boundary rules: the label of an explicit measurement is a CHAIN (every registered word
 * directly before the number must measure the unit; an unregistered explicit label alone, before or after the cue, fails closed; an
 * ambiguous word is judged against its own dimension); an immediately following retraction sentence (`The reading was not valid.`) and a
 * retraction or correction tail after a comma, a semicolon or a conjunction (`, correction: it was not measured`), complete or cut by an
 * ellipsis, withhold the reading they refer to; every numeric expression with a slash, division sign or ratio sign, however deeply
 * bracketed or spaced, is one unsupported lexeme on source AND claim text, and hidden characters are normalised on the claim exactly as
 * on the source; a value alone in a pipe cell grounds only next to a cell that names what it is (every role in an aligned-only row, a
 * hexadecimal literal anywhere); and a calendar date written in a factual field (month names included, observation, summary, hypothesis
 * and limitation) is an unsupported expression, while a scheduling date in a recommendation is masked and nothing else in that field is.
 *
 * /22 (AI-01R-F20) closes the recognition limits themselves: the label of a measurement is judged FIELD-WIDE (a sensor alias such as DTS or
 * Vcore always votes on its dimension, a quantity noun followed by a component noun such as `power supply` does not, an unknown qualifier hides
 * nothing, and `load`, `rail` and `usage` are never wildcards); a retraction (the closed vocabulary now includes inaccurate, incorrect,
 * unreliable and their kin) reaches back over up to two NEUTRAL sentences, on source and on claims, and a new measurement ends the search;
 * numeric expressions are recognised by ONE LINEAR SCAN over connector and operator characters (slash, division, ratio and multiplication
 * signs), so an expression of any length is one unsupported lexeme and never two independent quantities; a cut tail that could still become a
 * retraction clause (derived from that vocabulary, no list of prefixes) withholds the reading before it; a value in a pipe cell grounds only
 * when the neighbouring naming cells accept its KIND (a hexadecimal under `Count` or `Slot`, a unit under `Count`, are withheld); and a relative
 * or weekday time (`yesterday`, `last week`, `two days ago`, `on Monday`) in a sentence that carries a quantity is an unsupported expression,
 * while a recommendation may only schedule (a prospective cue and no past fact), never restate a past measurement.
 *
 * /23 (AI-01R-F21-C1) adds typed source-fact admission, with no published shape change and no new issue code or status: every numeric
 * source candidate becomes an internal typed fact (item, line, row, span, quantity, field provenance, lexer status, integrity, admission
 * decision) and ONE gate admits it to the grounding index, so no other route can re-promote a candidate the lexer withheld; a numeric
 * expression is owned BEFORE any token is masked (`1e3 / 4 V`, `2e3 x 4 V`, `1 + 4 V`, `1 ^ 4 V` and `1 / V` keep every operand out of the
 * index, on source AND claim text); the retraction window of a reading reaches over up to three following rows of the SAME item (a row with
 * a numeral or a pipe cell ends it), so a cut next row that could become a retraction withholds the reading before it; a value alone in a
 * pipe cell needs ONE role family among the cells that name it (`Address | 48 | Count` names two), and a SEL-fronted row without a date
 * (`7A | 07:16:00 | ...`) grounds only a unit-bearing decimal beside a compatible quantity label, never an id, a count or a hexadecimal value.
 * Rows omitted from the quoted excerpt are recorded (`tailOmitted`) as internal evidence only. Historical stored analyses are not revalidated.
 *
 * /24 (AI-01R-F21-C1-R1) closes four source-provenance gaps, again with no published shape change and no new issue code or status: numbered
 * metadata (`Note 2:`, `Error 2:`, `Row 7`) and timestamps are never measurements and no longer end a retraction search (a row is READ
 * first, so `The display was reviewed. The reading was invalid. Measured current 3 A.` withholds the earlier reading, and only a row with a
 * possible measurement ends the window afterwards); `the previous reading was retracted` is a retraction; numeric expressions are owned before
 * hexadecimal and scientific tokens are masked and across a unit (`0x1 / 4 V`, `1 V * 4 V`) and a dangling sign (`1 / - V`) keeps every
 * operand out of the index; a SEL-fronted row without a date grounds NOTHING, because a compatible unit proves numeric shape and not field
 * provenance (R1 kept one exception for a free-text second field; /25 withdraws it); and a typed
 * `occurrenceCount` is a metadata-origin COUNT fact that passes the same admission gate (a malformed count is recorded and grounds nothing).
 *
 * /25 (AI-01R-F21-C1-R2) closes three remaining source-provenance gaps, again with no published shape change and no new issue code or status:
 * the metadata header grammar is finite and covers a semicolon terminator, a revision parenthetical (`Note 2 (rev 3):`) and the sentence-start
 * headers `Id 2:`, `#2:` and `Rev 3:`, so a header row neither grounds a reading nor ends a retraction search; a unit between an operand and
 * its operator (`1 V x 4 V`, `1 V / -`, `1 [V] / 4 V`) keeps the whole expression one unsupported lexeme and releases no operand, and a
 * dangling `+` at the end of the text is incomplete; and the R1 exception for a free-text second field (`7A | Fan-1-A | 07:16:00 | Voltage |
 * 48 V`) is withdrawn by Owner decision, so every dateless SEL-fronted row grounds nothing.
 */
export const PROMPT_REVISION = 'sdris-ai-prompt/4';
export const OUTPUT_SCHEMA_REVISION = 'sdris.ai-analysis-output/2';
export const RESULT_SCHEMA_REVISION = 'sdris.ai-analysis-record/6';
export const MANIFEST_REVISION = 'sdris.ai-input-manifest/5';
export const VALIDATION_RULES_REVISION = 'sdris-ai-validation/25';
