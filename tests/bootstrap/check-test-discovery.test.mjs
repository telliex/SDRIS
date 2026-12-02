import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EXPECTED_STREAMS,
  MARKERS,
  SCENARIO_IDS,
  analyzeLog,
  formatReport,
  main,
} from '../../scripts/ci/check-test-discovery.mjs';

/**
 * S0-10 Package B: tests of the test discovery checker (specification section 7, Package B test matrix).
 *
 * The valid fixture at the end of this file is a REAL captured `pnpm db:test` log: the accepted fresh-clone run of
 * `aeb1e87` (database 53, investigation 91, api 151 and runtime 5 tests, 300 in all, with exactly the two gated suites
 * skipped). Two things were done to it, and nothing else: the per-record YAML duration blocks were removed to keep the
 * file small (the parser must, and does, also accept them, see the test that puts them back), and the absolute path
 * of the author's checkout in the pnpm banner lines was replaced by `/repo`. Every invalid case below is a mutation of
 * that real log, so each one fails for the reason it names and for no accident of hand-written text.
 * Test names are never changed to suit the checker: if a test is renamed, the checker's constants change with it.
 */

const SCRIPT = fileURLToPath(new URL('../../scripts/ci/check-test-discovery.mjs', import.meta.url));
const real = () => REAL_LOG.split('\n');
const analyze = (ls) => analyzeLog(ls.join('\n'));
const codesOf = (result) => [...new Set(result.violations.map((v) => v.code))].sort();

const M = Object.fromEntries(MARKERS.map((m) => [m.id, m.title]));
const FILE_LEVEL = {
  persistence: 'WP-05 F1 write fence on real PostgreSQL',
  g1Child: 'keeps the issuer clock separate from the service clock',
  d10First:
    'has the controls it claims: unique, on catalogued scenarios, in several distinct error classes',
  d10Second:
    'a deviation that changes nothing is not rejected: the controls do not fail by construction',
  d10Cleanup: 'every database of the controls is gone',
};

/** Index of the `# Subtest:` header of `title` (at `depth`) and of its closing result record. */
function block(ls, title, depth = 0, from = 0) {
  const pad = ' '.repeat(depth * 4);
  const start = ls.findIndex((l, i) => i >= from && l === `${pad}# Subtest: ${title}`);
  assert.ok(start >= 0, `the header "${title}" exists at depth ${depth}`);
  const end = ls.findIndex(
    (l, i) => i > start && (l.startsWith(`${pad}ok `) || l.startsWith(`${pad}not ok `)),
  );
  assert.ok(end > start, `the result record of "${title}" exists`);
  return [start, end];
}
const without = (ls, [start, end]) => [...ls.slice(0, start), ...ls.slice(end + 1)];
const doubled = (ls, [start, end]) => [
  ...ls.slice(0, end + 1),
  ...ls.slice(start, end + 1),
  ...ls.slice(end + 1),
];
const edit = (ls, index, fn) => ls.map((l, i) => (i === index ? fn(l) : l));
const renameTitle = (ls, from, to) => ls.map((l) => (l.includes(from) ? l.replace(from, to) : l));
const resultLine = (ls, title, depth) => {
  const [, end] = block(ls, title, depth);
  return end;
};

function expectFailure(ls, expectedCode, note) {
  const result = analyze(ls);
  assert.equal(result.ok, false, `${note}: the log must be rejected`);
  assert.ok(
    codesOf(result).includes(expectedCode),
    `${note}: expected ${expectedCode}, got ${JSON.stringify(result.violations.map((v) => `${v.code}: ${v.message}`))}`,
  );
  return result;
}

describe('the valid fixture (a real captured pnpm db:test log)', () => {
  it('is accepted, with the exact inventory of the accepted run', () => {
    const result = analyzeLog(REAL_LOG);
    assert.deepEqual(result.violations, []);
    assert.equal(result.ok, true);
    assert.equal(result.inventory.streams.length, EXPECTED_STREAMS);
    assert.deepEqual(
      result.inventory.streams.map((s) => [s.tests, s.pass]),
      [
        [53, 53],
        [91, 91],
        [151, 151],
        [5, 5],
      ],
    );
    assert.deepEqual(result.inventory.totals, { tests: 300, pass: 300 });
    assert.equal(result.inventory.scenarioIds.length, 46);
    assert.deepEqual([...result.inventory.scenarioIds].sort(), [...SCENARIO_IDS].sort());
    assert.deepEqual(
      Object.entries(result.inventory.markers).map(([id, m]) => [id, m.children]),
      [
        ['M-1', 48],
        ['M-2', 5],
        ['M-3', 12],
        ['M-4', 1],
        ['M-5', 5],
        ['M-6', 0],
        ['M-7', 0],
      ],
    );
    assert.deepEqual(
      result.inventory.skipRecords.map((r) => [r.directive, r.depth]),
      [
        ['SKIP', 0],
        ['SKIP', 0],
      ],
    );
    assert.match(formatReport(result), /^PASS: .*300 tests/);
  });

  it('is accepted with its YAML blocks put back, CRLF line endings and extra noise around it', () => {
    const withYaml = real().flatMap((l) =>
      /^ *(ok|not ok) \d+ - /.test(l)
        ? [
            l,
            `${' '.repeat(l.length - l.trimStart().length)}  ---`,
            `${' '.repeat(l.length - l.trimStart().length)}  duration_ms: 1.5`,
            `${' '.repeat(l.length - l.trimStart().length)}  note: 'ok 9 - not a record # SKIP'`,
            `${' '.repeat(l.length - l.trimStart().length)}  ...`,
          ]
        : [l],
    );
    assert.deepEqual(analyze(withYaml).violations, []);
    assert.equal(analyzeLog(REAL_LOG.replace(/\n/g, '\r\n')).ok, true);
    assert.equal(analyzeLog(`some banner\n\n${REAL_LOG}\ntrailing text\n`).ok, true);
  });

  it('records the counts as evidence and does not assert a brittle total', () => {
    const changed = real().map((l) => (l === '# tests 53' ? '# tests 54' : l));
    const result = analyze(changed);
    assert.equal(result.ok, true);
    assert.equal(result.inventory.streams[0].tests, 54);
  });
});

describe('empty, truncated and unparseable logs fail', () => {
  it('rejects an empty log, a blank log and input that is not a string', () => {
    for (const bad of ['', '  \n\n', undefined, null]) {
      const result = analyzeLog(bad);
      assert.equal(result.ok, false);
      assert.deepEqual(codesOf(result), ['empty-log']);
    }
  });

  it('rejects text that is not TAP at all, without throwing', () => {
    const result = analyzeLog('this is not a test log\nat all\n');
    assert.equal(result.ok, false);
    assert.ok(codesOf(result).includes('stream-count'));
    assert.doesNotThrow(() => analyzeLog('\u0000\u0001 ok 1 - \n---\n# Subtest:'));
  });

  it('rejects a log with a missing TAP stream and one with an extra stream', () => {
    const ls = real();
    const lastStream = ls.lastIndexOf('TAP version 13');
    expectFailure(ls.slice(0, lastStream), 'stream-count', 'the fourth stream is missing');
    expectFailure([...ls, 'TAP version 13'], 'stream-count', 'a fifth stream was started');
  });

  it('rejects a log cut off in the middle of a stream', () => {
    const ls = real();
    const cut = ls.indexOf(
      '    # Subtest: LA-05: L1 to L4, the complete audit delta and the exact id and clock readings',
    );
    assert.ok(cut > 0);
    const result = expectFailure(ls.slice(0, cut + 1), 'truncated-record', 'cut inside M-1');
    assert.ok(codesOf(result).includes('incomplete-summary'));
    assert.ok(codesOf(result).includes('stream-count'));
  });

  it('rejects a truncated record and a result line that cannot be parsed', () => {
    const ls = real();
    const index = resultLine(ls, FILE_LEVEL.g1Child, 1);
    expectFailure(
      edit(ls, index, (l) => l.replace(/ - .*$/, ' -')),
      'malformed-record',
      'a record with no title',
    );
    expectFailure(
      edit(ls, index, (l) => l.replace(/^( *)ok \d+ - /, '$1ok x - ')),
      'malformed-record',
      'a record with a non-numeric position',
    );
  });

  it('rejects a header whose result record is missing, and a record that closes another header', () => {
    const ls = real();
    const index = resultLine(ls, FILE_LEVEL.g1Child, 1);
    expectFailure(
      ls.filter((_, i) => i !== index),
      'truncated-record',
      'the result record was lost',
    );
    expectFailure(
      edit(ls, index, (l) => l.replace(FILE_LEVEL.g1Child, 'something else')),
      'title-mismatch',
      'the record carries a different title',
    );
  });

  it('rejects an invalid indentation', () => {
    const ls = real();
    const [start, end] = block(ls, FILE_LEVEL.g1Child, 1);
    const indented = ls.map((l, i) => (i === start || i === end ? `  ${l}` : l));
    expectFailure(indented, 'invalid-indentation', 'a two-space shift');
  });
});

describe('the markers M-1 to M-7: presence, uniqueness, depth', () => {
  for (const id of ['M-1', 'M-2', 'M-3', 'M-4', 'M-5', 'M-6', 'M-7']) {
    it(`a missing ${id} is rejected`, () => {
      const ls = real();
      expectFailure(without(ls, block(ls, M[id])), 'missing-marker', `${id} removed`);
    });
  }

  for (const id of ['M-1', 'M-2', 'M-3', 'M-4', 'M-5', 'M-6', 'M-7']) {
    it(`a duplicated ${id} is rejected`, () => {
      const ls = real();
      expectFailure(doubled(ls, block(ls, M[id])), 'duplicate-marker', `${id} registered twice`);
    });
  }

  it('rejects a marker that appears nested below the top level', () => {
    const ls = real();
    const [start, end] = block(ls, M['M-4']);
    const nested = ls.map((l, i) => (i >= start && i <= end ? `    ${l}` : l));
    const result = analyze(nested);
    assert.equal(result.ok, false);
    assert.ok(
      codesOf(result).some((c) =>
        ['marker-not-top-level', 'missing-marker', 'structure'].includes(c),
      ),
    );
  });
});

describe('M-1: all 46 catalogue scenarios', () => {
  it('rejects a missing scenario, and names it', () => {
    const ls = real();
    const range = block(
      ls,
      'LA-09: L1 to L4, the complete audit delta and the exact id and clock readings',
      1,
    );
    const result = expectFailure(without(ls, range), 'missing-child', 'LA-09 removed');
    assert.match(
      result.violations.find((v) => v.code === 'missing-child').message,
      /scenario LA-09/,
    );
  });

  it('rejects a duplicated scenario and a renamed one', () => {
    const ls = real();
    const range = block(
      ls,
      'RU-03: L1 to L4, the complete audit delta and the exact id and clock readings',
      1,
    );
    expectFailure(doubled(ls, range), 'duplicate-child', 'RU-03 twice');
    expectFailure(
      renameTitle(ls, 'RU-04: L1 to L4', 'RU-4: L1 to L4'),
      'missing-child',
      'RU-04 renamed',
    );
  });

  it('rejects a scenario outside the catalogue', () => {
    const ls = real();
    expectFailure(
      renameTitle(ls, 'GU-02: L1 to L4', 'ZZ-02: L1 to L4'),
      'unknown-scenario',
      'an unknown id',
    );
  });

  it('rejects a missing exact child of M-1', () => {
    const ls = real();
    const range = block(
      ls,
      'selects exactly the authorized scenarios, each declared by S0-08 and none the race',
      1,
    );
    expectFailure(without(ls, range), 'missing-child', 'the selection test removed');
  });

  it('rejects a scenario that ran but was skipped, and one that failed under a passing parent', () => {
    const ls = real();
    const skipped = resultLine(
      ls,
      'RU-01: L1 to L4, the complete audit delta and the exact id and clock readings',
      1,
    );
    expectFailure(
      edit(ls, skipped, (l) => `${l} # SKIP not today`),
      'unexpected-directive',
      'a skipped scenario',
    );
    const failed = edit(ls, skipped, (l) => l.replace('    ok ', '    not ok '));
    const result = expectFailure(failed, 'failed-test', 'a failing scenario');
    const parent = failed[resultLine(failed, M['M-1'], 0)];
    assert.ok(
      parent.startsWith('ok '),
      'the parent still reports ok: a passing parent hides nothing',
    );
    assert.ok(result.violations.some((v) => v.code === 'failed-test'));
  });
});

describe('M-2, M-4 and M-5: required children', () => {
  it('rejects a missing replay pass, shuffled pass or cleanup record', () => {
    const ls = real();
    for (const prefix of ['replay pass', 'shuffled pass', 'every database of the three passes']) {
      const title = ls
        .find((l) => l.startsWith(`    # Subtest: ${prefix}`))
        .replace('    # Subtest: ', '');
      expectFailure(without(ls, block(ls, title, 1)), 'missing-child', `${prefix} removed`);
    }
  });

  it('rejects the timeout negative control removed from its suite, and a G1 child removed', () => {
    const ls = real();
    const timeoutTitle =
      'a deterministic results timeout is a reported failure that ends only the writers, crashes nothing and cleans up';
    expectFailure(
      without(ls, block(ls, timeoutTitle, 1)),
      'missing-child',
      'the timeout test removed',
    );
    expectFailure(
      without(ls, block(ls, FILE_LEVEL.g1Child, 1)),
      'missing-child',
      'a G1 child removed',
    );
  });

  it('rejects a required suite that registered no child at all', () => {
    const ls = real();
    const [start, end] = block(ls, M['M-4']);
    const emptied = [...ls.slice(0, start + 1), ls[end]];
    const result = expectFailure(emptied, 'required-without-children', 'M-4 emptied');
    assert.ok(
      codesOf(result).includes('missing-plan') || codesOf(result).includes('missing-child'),
    );
  });

  it('rejects a required suite whose plan is missing or does not match its children', () => {
    const ls = real();
    const [start, end] = block(ls, M['M-2']);
    const planIndex = ls.findIndex((l, i) => i > start && i < end && l === '    1..5');
    assert.ok(planIndex > 0);
    expectFailure(
      ls.filter((_, i) => i !== planIndex),
      'missing-plan',
      'the plan line removed',
    );
    expectFailure(
      edit(ls, planIndex, () => '    1..6'),
      'plan-mismatch',
      'the plan promises a sixth child',
    );
  });
});

describe('M-3: the exact D10 child titles and the nine controls', () => {
  it('rejects a missing and a duplicated D10 control record', () => {
    const ls = real();
    const suffix = 'is rejected for exactly the stated reason, and the normal executor passes';
    const firstControl = ls.findIndex((l) => l.startsWith('    # Subtest: ') && l.endsWith(suffix));
    const title = ls[firstControl].replace('    # Subtest: ', '');
    const result = expectFailure(
      without(ls, block(ls, title, 1)),
      'missing-child',
      'a control removed',
    );
    assert.match(
      result.violations.find((v) => v.code === 'missing-child').message,
      /D10 control records.*must appear 9 time\(s\) but appears 8/,
    );
    expectFailure(
      doubled(ls, block(ls, title, 1)),
      'duplicate-child',
      'a control registered twice',
    );
  });

  it('the valid log has exactly nine control records, each under the full title rule', () => {
    const controls = real().filter(
      (l) =>
        l.startsWith('    ok ') &&
        l.endsWith('is rejected for exactly the stated reason, and the normal executor passes'),
    );
    assert.equal(controls.length, 9);
  });

  it('rejects the first required full title when it is abbreviated', () => {
    const ls = real();
    expectFailure(
      renameTitle(ls, FILE_LEVEL.d10First, 'has the controls it claims'),
      'missing-child',
      'first title abbreviated',
    );
  });

  it('rejects the second required full title when it is abbreviated', () => {
    const ls = real();
    expectFailure(
      renameTitle(ls, FILE_LEVEL.d10Second, 'a deviation that changes nothing is not rejected'),
      'missing-child',
      'second title abbreviated',
    );
  });

  it('rejects a title that only begins with or contains the required one (no prefix or substring matching)', () => {
    const ls = real();
    expectFailure(
      renameTitle(ls, FILE_LEVEL.d10First, `${FILE_LEVEL.d10First} (and more)`),
      'missing-child',
      'a longer title that begins with the required one',
    );
    expectFailure(
      renameTitle(ls, FILE_LEVEL.d10Second, `so ${FILE_LEVEL.d10Second}`),
      'missing-child',
      'a title that contains the required one',
    );
  });

  it('rejects a required child missing, a similarly named child in its place, and a duplicate', () => {
    const ls = real();
    expectFailure(
      without(ls, block(ls, FILE_LEVEL.d10Cleanup, 1)),
      'missing-child',
      'the cleanup child missing',
    );
    expectFailure(
      renameTitle(
        ls,
        FILE_LEVEL.d10Second,
        'a deviation that changes nothing is not rejected: the controls do fail by construction',
      ),
      'missing-child',
      'a similarly named child replaces the second title',
    );
    expectFailure(
      doubled(ls, block(ls, FILE_LEVEL.d10First, 1)),
      'duplicate-child',
      'the first title twice',
    );
  });

  it('rejects a required D10 child that was skipped or marked TODO', () => {
    const ls = real();
    const index = resultLine(ls, FILE_LEVEL.d10First, 1);
    expectFailure(
      edit(ls, index, (l) => `${l} # SKIP flaky`),
      'unexpected-directive',
      'a required child skipped',
    );
    expectFailure(
      edit(ls, index, (l) => `${l} # TODO later`),
      'unexpected-directive',
      'a required child TODO',
    );
  });
});

describe('skips and TODOs: only the two gated top-level suites may carry one', () => {
  it('rejects an unexpected skipped persistence suite at the top level', () => {
    const ls = real();
    const index = resultLine(ls, FILE_LEVEL.persistence, 0);
    const result = expectFailure(
      edit(ls, index, (l) => `${l} # SKIP temporarily disabled`),
      'unexpected-directive',
      'a persistence suite skipped',
    );
    assert.match(
      result.violations.find((v) => v.code === 'unexpected-directive').message,
      /depth 0/,
    );
  });

  it('rejects a nested skipped G1 characterization test whose parent still says ok', () => {
    const ls = real();
    const nested = edit(ls, resultLine(ls, FILE_LEVEL.g1Child, 1), (l) => `${l} # SKIP not today`);
    const parent = nested[resultLine(nested, M['M-5'], 0)];
    assert.ok(
      parent.startsWith('ok ') && !/# (SKIP|TODO)/.test(parent),
      'the parent reports a plain ok',
    );
    const result = expectFailure(nested, 'unexpected-directive', 'a nested skip');
    assert.match(
      result.violations.find((v) => v.code === 'unexpected-directive').message,
      /depth 1/,
    );
  });

  it('rejects an unexpected TODO, nested or top level', () => {
    const ls = real();
    const nested = expectFailure(
      edit(ls, resultLine(ls, FILE_LEVEL.g1Child, 1), (l) => `${l} # TODO later`),
      'unexpected-directive',
      'a nested TODO',
    );
    assert.match(nested.violations.find((v) => v.code === 'unexpected-directive').message, /TODO/);
    expectFailure(
      edit(ls, resultLine(ls, FILE_LEVEL.persistence, 0), (l) => `${l} # todo later`),
      'unexpected-directive',
      'a top-level TODO in lower case',
    );
  });

  it('rejects a required entry skipped as a whole', () => {
    const ls = real();
    const [start, end] = block(ls, M['M-2']);
    const skipped = [...ls.slice(0, start + 1), `${ls[end]} # SKIP gated`, ...ls.slice(end + 1)];
    const result = expectFailure(skipped, 'unexpected-directive', 'M-2 skipped as a whole');
    assert.ok(
      codesOf(result).includes('required-without-children') ||
        codesOf(result).includes('required-not-passing'),
    );
  });

  it('rejects a gated suite recorded as a TODO or as a nested record', () => {
    const ls = real();
    expectFailure(
      edit(ls, resultLine(ls, M['M-7'], 0), (l) => l.replace('# SKIP', '# TODO')),
      'unexpected-directive',
      'the permitted record uses TODO instead of SKIP',
    );
  });

  it('rejects a gated entry that runs instead of skipping', () => {
    const ls = real();
    const running = edit(ls, resultLine(ls, M['M-6'], 0), (l) => l.replace(/ # SKIP.*$/, ''));
    expectFailure(running, 'gated-executed', 'M-6 ran');
    const g5 = edit(ls, resultLine(ls, M['M-7'], 0), (l) => l.replace(/ # SKIP.*$/, ''));
    expectFailure(g5, 'gated-executed', 'M-7 ran');
  });

  it('rejects the output of a gated G5 run even if its record still says skipped', () => {
    const ls = real();
    const noisy = [
      ...ls,
      '# G5 run 1/20: PASS winner=A barrier=2polls/12ms total=80ms dropped=true',
    ];
    expectFailure(noisy, 'gated-output', 'a G5 run line');
    expectFailure(
      [...ls, '# G5 completed 20/20 runs; winners {"A":10,"B":10}'],
      'gated-output',
      'the G5 summary line',
    );
  });

  it('rejects a gated suite that has children', () => {
    const ls = real();
    const [start, end] = block(ls, M['M-6']);
    const child = ['    # Subtest: hidden child', '    ok 1 - hidden child', '    1..1'];
    const withChild = [
      ...ls.slice(0, start + 1),
      ...child,
      ...ls.slice(start + 1, end + 1),
      ...ls.slice(end + 1),
    ];
    expectFailure(withChild, 'gated-with-children', 'children under a skipped gated suite');
  });

  it('rejects a gated-looking skip that is nested instead of top level', () => {
    const ls = real();
    const [gatedStart, gatedEnd] = block(ls, M['M-6']);
    const copy = ls.slice(gatedStart, gatedEnd + 1).map((l) => `    ${l}`);
    const [, hostEnd] = block(ls, M['M-4']);
    const nested = [...ls.slice(0, hostEnd - 1), ...copy, ...ls.slice(hostEnd - 1)];
    const result = expectFailure(
      nested,
      'unexpected-directive',
      'a permitted skip hidden at depth 1',
    );
    assert.match(
      result.violations.find((v) => v.code === 'unexpected-directive').message,
      /depth 1/,
    );
    assert.ok(codesOf(result).includes('marker-not-top-level'));
  });

  it('accepts exactly the two permitted gated skips and nothing else', () => {
    const result = analyzeLog(REAL_LOG);
    assert.deepEqual(
      result.inventory.skipRecords.map((r) => r.path),
      [M['M-6'], M['M-7']],
    );
  });
});

describe('failures hidden behind a passing parent, and the stage summaries', () => {
  it('rejects a failing child under a parent that reports ok', () => {
    const ls = real();
    const index = resultLine(ls, FILE_LEVEL.g1Child, 1);
    const failed = edit(ls, index, (l) => l.replace('    ok ', '    not ok '));
    assert.ok(failed[resultLine(failed, M['M-5'], 0)].startsWith('ok '));
    expectFailure(failed, 'failed-test', 'a failing child');
  });

  for (const key of ['fail', 'cancelled', 'skipped', 'todo']) {
    it(`rejects "# ${key}" above zero in a stage summary even when every record looks clean`, () => {
      const ls = real();
      const index = ls.findIndex((l) => l === `# ${key} 0`);
      assert.ok(index > 0);
      const result = expectFailure(
        edit(ls, index, () => `# ${key} 1`),
        'summary-nonzero',
        `${key} 1`,
      );
      assert.equal(result.violations.filter((v) => v.code === 'unexpected-directive').length, 0);
    });
  }

  it('rejects a missing, non-numeric or repeated summary line', () => {
    const ls = real();
    const index = ls.findIndex((l) => l === '# todo 0');
    expectFailure(
      ls.filter((_, i) => i !== index),
      'incomplete-summary',
      'a missing summary line',
    );
    expectFailure(
      edit(ls, index, () => '# todo none'),
      'incomplete-summary',
      'a non-numeric value',
    );
    expectFailure(doubled(ls, [index, index]), 'ambiguous-summary', 'a repeated summary line');
  });

  it('rejects a stream plan that does not match its top-level records', () => {
    const ls = real();
    const index = ls.findIndex((l) => /^1\.\.\d+$/.test(l));
    assert.ok(index > 0);
    expectFailure(
      edit(ls, index, () => '1..99'),
      'plan-mismatch',
      'a wrong stream plan',
    );
  });
});

describe('the command line', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'discovery-'));
  const run = (args) => {
    try {
      const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { status: 0, stdout };
    } catch (error) {
      return {
        status: error.status,
        stdout: String(error.stdout ?? ''),
        stderr: String(error.stderr ?? ''),
      };
    }
  };

  it('exits 0 on the valid log and writes the inventory file', () => {
    const dir = tmp();
    try {
      writeFileSync(join(dir, 'log.txt'), REAL_LOG);
      const result = run([join(dir, 'log.txt'), '--inventory', join(dir, 'inventory.json')]);
      assert.equal(result.status, 0);
      assert.match(result.stdout, /^PASS:/);
      const inventory = JSON.parse(readFileSync(join(dir, 'inventory.json'), 'utf8'));
      assert.equal(inventory.ok, true);
      assert.equal(inventory.inventory.totals.tests, 300);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 1 on a violating log, a missing file and an empty file, and names the rule', () => {
    const dir = tmp();
    try {
      const bad = real();
      writeFileSync(join(dir, 'bad.txt'), without(bad, block(bad, M['M-2'])).join('\n'));
      writeFileSync(join(dir, 'empty.txt'), '');
      const violating = run([join(dir, 'bad.txt'), '--inventory', join(dir, 'bad.json')]);
      assert.equal(violating.status, 1);
      assert.match(violating.stdout, /\[missing-marker\]/);
      assert.equal(JSON.parse(readFileSync(join(dir, 'bad.json'), 'utf8')).ok, false);
      const missing = run([join(dir, 'does-not-exist.txt')]);
      assert.equal(missing.status, 1);
      assert.match(missing.stdout, /\[unreadable-log\]/);
      assert.equal(run([join(dir, 'empty.txt')]).status, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 2 on wrong usage', () => {
    assert.equal(run([]).status, 2);
    assert.equal(run(['a.txt', 'b.txt']).status, 2);
    assert.equal(run(['a.txt', '--inventory']).status, 2);
    assert.equal(main(['node', 'check-test-discovery.mjs']), 2);
  });
});

describe('the contract table', () => {
  it('names seven markers, two of them gated, and 46 distinct scenario ids', () => {
    assert.deepEqual(
      MARKERS.map((m) => [m.id, m.gated]),
      [
        ['M-1', false],
        ['M-2', false],
        ['M-3', false],
        ['M-4', false],
        ['M-5', false],
        ['M-6', true],
        ['M-7', true],
      ],
    );
    assert.equal(new Set(SCENARIO_IDS).size, 46);
  });
});

/** The real captured log (see the note at the top of this file). */
const REAL_LOG = `
> sdris@0.0.0 db:test /repo
> pnpm --filter @sdris/database run test:integration && pnpm --filter @sdris/investigation run test:integration && pnpm --filter @sdris/api run test:integration && pnpm test:runtime


> @sdris/database@0.0.0 test:integration /repo/infrastructure/database
> tsx --conditions=sdris-source --test --test-concurrency=1 "src/**/*.integration.test.ts"

TAP version 13
# Subtest: transaction-control scanner vs PostgreSQL (differential)
    # Subtest: flags every generated script that commits or ends its transaction, including commit-then-error
    ok 1 - flags every generated script that commits or ends its transaction, including commit-then-error
    1..1
ok 1 - transaction-control scanner vs PostgreSQL (differential)
# Subtest: migrations against real PostgreSQL
    # Subtest: applies the baseline to a fresh database and creates every owned schema
    ok 1 - applies the baseline to a fresh database and creates every owned schema
    # Subtest: creates only the tracking table and the Investigation tables, each in its owning schema
    ok 2 - creates only the tracking table and the Investigation tables, each in its owning schema
    # Subtest: is repeatable: re-running applies nothing and duplicates nothing
    ok 3 - is repeatable: re-running applies nothing and duplicates nothing
    # Subtest: makes applied versions observable with a checksum
    ok 4 - makes applied versions observable with a checksum
    # Subtest: applies a newly added migration exactly once
    ok 5 - applies a newly added migration exactly once
    # Subtest: rejects an edited applied migration and changes nothing
    ok 6 - rejects an edited applied migration and changes nothing
    # Subtest: rejects a recorded migration whose file has disappeared
    ok 7 - rejects a recorded migration whose file has disappeared
    # Subtest: rejects a new migration numbered below one already applied
    ok 8 - rejects a new migration numbered below one already applied
    # Subtest: rolls back a failing migration, records nothing, and reports the file
    ok 9 - rolls back a failing migration, records nothing, and reports the file
    # Subtest: runs each script inside one explicit transaction together with its tracking row
    ok 10 - runs each script inside one explicit transaction together with its tracking row
    # Subtest: rejects a script that commits on its own, before anything is applied
    ok 11 - rejects a script that commits on its own, before anything is applied
    # Subtest: does not run an earlier valid script when a later one is rejected
    ok 12 - does not run an earlier valid script when a later one is rejected
    # Subtest: rejects the scanner bypasses found in review before anything runs (CR comment, begin-atomic lookalike)
    ok 13 - rejects the scanner bypasses found in review before anything runs (CR comment, begin-atomic lookalike)
    # Subtest: serialises concurrent runners: each script is applied exactly once
    ok 14 - serialises concurrent runners: each script is applied exactly once
    # Subtest: tracks seeds separately and applies them once
    ok 15 - tracks seeds separately and applies them once
    1..15
ok 2 - migrations against real PostgreSQL
# Subtest: db CLI against real PostgreSQL
    # Subtest: migrate, status and seed succeed and are repeatable
    ok 1 - migrate, status and seed succeed and are repeatable
    # Subtest: reset drops and recreates SDRIS schemas on an allowed target
    ok 2 - reset drops and recreates SDRIS schemas on an allowed target
    # Subtest: reset and seed are refused for non-development targets, before any connection
    ok 3 - reset and seed are refused for non-development targets, before any connection
    # Subtest: migration failure exits non-zero with an actionable message
    ok 4 - migration failure exits non-zero with an actionable message
    # Subtest: reports an unreachable database with exit code 2
    ok 5 - reports an unreachable database with exit code 2
    1..5
ok 3 - db CLI against real PostgreSQL
# Subtest: runner invariant under session-setting drift (real PostgreSQL)
    # Subtest: is a real drift: the session defaults used below are actually off
    ok 1 - is a real drift: the session defaults used below are actually off
    # Subtest: leaves no schema, data or ledger row from a rejected script when a previous migration turned the setting off
    ok 2 - leaves no schema, data or ledger row from a rejected script when a previous migration turned the setting off
    # Subtest: still applies a later valid migration, whose meaning needs the setting on, when a previous migration turned the setting off
    ok 3 - still applies a later valid migration, whose meaning needs the setting on, when a previous migration turned the setting off
    # Subtest: leaves no schema, data or ledger row from a rejected script when the database default is off
    ok 4 - leaves no schema, data or ledger row from a rejected script when the database default is off
    # Subtest: still applies a later valid migration, whose meaning needs the setting on, when the database default is off
    ok 5 - still applies a later valid migration, whose meaning needs the setting on, when the database default is off
    # Subtest: leaves no schema, data or ledger row from a rejected script when the connection was opened with the setting off
    ok 6 - leaves no schema, data or ledger row from a rejected script when the connection was opened with the setting off
    # Subtest: still applies a later valid migration, whose meaning needs the setting on, when the connection was opened with the setting off
    ok 7 - still applies a later valid migration, whose meaning needs the setting on, when the connection was opened with the setting off
    # Subtest: leaves no schema, data or ledger row from a rejected script when every source is off at once
    ok 8 - leaves no schema, data or ledger row from a rejected script when every source is off at once
    # Subtest: still applies a later valid migration, whose meaning needs the setting on, when every source is off at once
    ok 9 - still applies a later valid migration, whose meaning needs the setting on, when every source is off at once
    # Subtest: recovers across files: after a rejected script is removed, the next migration applies
    ok 10 - recovers across files: after a rejected script is removed, the next migration applies
    # Subtest: keeps every generated script all-or-nothing, whatever the session default was
    ok 11 - keeps every generated script all-or-nothing, whatever the session default was
    1..11
ok 4 - runner invariant under session-setting drift (real PostgreSQL)
# Subtest: PersistenceHandle against real PostgreSQL
    # Subtest: commits writes made through the executor of a unit of work
    ok 1 - commits writes made through the executor of a unit of work
    # Subtest: rolls back everything when the unit of work fails
    ok 2 - rolls back everything when the unit of work fails
    # Subtest: refuses to use a transaction context after the unit of work ended
    ok 3 - refuses to use a transaction context after the unit of work ended
    1..3
ok 5 - PersistenceHandle against real PostgreSQL
# Subtest: persistence capabilities against real PostgreSQL
    # Subtest: transactions
        # Subtest: commits multiple writes together
        ok 1 - commits multiple writes together
        # Subtest: rolls back every write when the unit of work fails, and propagates the error
        ok 2 - rolls back every write when the unit of work fails, and propagates the error
        # Subtest: rolls back earlier writes when a later statement fails in the database
        ok 3 - rolls back earlier writes when a later statement fails in the database
        # Subtest: does not see uncommitted writes from another transaction
        ok 4 - does not see uncommitted writes from another transaction
        # Subtest: invalidates a transaction context once the unit of work has finished
        ok 5 - invalidates a transaction context once the unit of work has finished
        # Subtest: writes domain state, audit and outbox atomically
        ok 6 - writes domain state, audit and outbox atomically
        # Subtest: leaves no domain, audit or outbox row when the unit fails midway
        ok 7 - leaves no domain, audit or outbox row when the unit fails midway
        1..7
    ok 1 - transactions
    # Subtest: optimistic concurrency
        # Subtest: succeeds when the expected version matches and increments it
        ok 1 - succeeds when the expected version matches and increments it
        # Subtest: rejects a stale version as a conflict and does not change the row
        ok 2 - rejects a stale version as a conflict and does not change the row
        # Subtest: treats a missing row as a conflict, not a success
        ok 3 - treats a missing row as a conflict, not a success
        # Subtest: lets exactly one of many simultaneous updaters win
        ok 4 - lets exactly one of many simultaneous updaters win
        # Subtest: loses no update when competing writers retry on conflict
        ok 5 - loses no update when competing writers retry on conflict
        1..5
    ok 2 - optimistic concurrency
    # Subtest: idempotency
        # Subtest: creates once, then recognises a repeat of the same request
        ok 1 - creates once, then recognises a repeat of the same request
        # Subtest: flags key reuse with a different payload as a conflict
        ok 2 - flags key reuse with a different payload as a conflict
        # Subtest: scopes keys: the same key in another scope is independent
        ok 3 - scopes keys: the same key in another scope is independent
        # Subtest: enforces uniqueness in the database itself, not just in application code
        ok 4 - enforces uniqueness in the database itself, not just in application code
        # Subtest: commits exactly one record when many identical requests race
        ok 5 - commits exactly one record when many identical requests race
        # Subtest: separates the winner from conflicting payloads when requests race
        ok 6 - separates the winner from conflicting payloads when requests race
        1..6
    ok 3 - idempotency
    1..3
ok 6 - persistence capabilities against real PostgreSQL
1..6
# tests 53
# suites 9
# pass 53
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 10000.532292

> @sdris/investigation@0.0.0 test:integration /repo/modules/investigation
> tsx --conditions=sdris-source --test --test-concurrency=1 "src/**/*.integration.test.ts"

TAP version 13
# Subtest: WP-05 F1 write fence on real PostgreSQL
    # Subtest: before the fence the check fails: a legacy login role and a superuser-owned schema are findings
    ok 1 - before the fence the check fails: a legacy login role and a superuser-owned schema are findings
    # Subtest: item 1: after the fence only the writer role and the documented bypass role are effective writers
    ok 2 - item 1: after the fence only the writer role and the documented bypass role are effective writers
    # Subtest: item 1 (negative): one INSERT grant left on a legacy role makes the check fail, and activation holds writes
    ok 3 - item 1 (negative): one INSERT grant left on a legacy role makes the check fail, and activation holds writes
    # Subtest: item 2: an old writer that reconnects after a clean verification is refused
        # Subtest: a process restart: the legacy credential fails at login, and no row appears
        ok 1 - a process restart: the legacy credential fails at login, and no row appears
        # Subtest: a reconnect: the legacy credential fails at login, and no row appears
        ok 2 - a reconnect: the legacy credential fails at login, and no row appears
        # Subtest: an overlapping deployment (while the audited writer is connected): the legacy credential fails at login, and no row appears
        ok 3 - an overlapping deployment (while the audited writer is connected): the legacy credential fails at login, and no row appears
        # Subtest: a scheduled job: the legacy credential fails at login, and no row appears
        ok 4 - a scheduled job: the legacy credential fails at login, and no row appears
        # Subtest: a worker: the legacy credential fails at login, and no row appears
        ok 5 - a worker: the legacy credential fails at login, and no row appears
        # Subtest: a legacy role that logs in but lost its privileges fails with 42501 on each domain table and the case version
        ok 6 - a legacy role that logs in but lost its privileges fails with 42501 on each domain table and the case version
        1..6
    ok 4 - item 2: an old writer that reconnects after a clean verification is refused
    # Subtest: item 3: application_name is not a boundary: the audited build's name with a legacy credential is refused
    ok 5 - item 3: application_name is not a boundary: the audited build's name with a legacy credential is refused
    # Subtest: item 14: the audited writer runs all four commands and the reads, with least privilege and no more
    ok 6 - item 14: the audited writer runs all four commands and the reads, with least privilege and no more
    # Subtest: item 14 (negative controls): each listed privilege is required
        # Subtest: without SELECT on test_attempt, registerTestAttempt and linkAttempt fail with 42501
        ok 1 - without SELECT on test_attempt, registerTestAttempt and linkAttempt fail with 42501
        # Subtest: without USAGE on the schema, a command fails with 42501
        ok 2 - without USAGE on the schema, a command fails with 42501
        # Subtest: without INSERT on audit_record, every mutation fails with 42501 and rolls back
        ok 3 - without INSERT on audit_record, every mutation fails with 42501 and rolls back
        # Subtest: without UPDATE on the case version, linkAttempt fails with 42501 and rolls back
        ok 4 - without UPDATE on the case version, linkAttempt fails with 42501 and rolls back
        1..4
    ok 7 - item 14 (negative controls): each listed privilege is required
    # Subtest: item 5: the completeness query finds an unaudited write by id and subject, not by timestamp, and cannot see a deletion
    ok 8 - item 5: the completeness query finds an unaudited write by id and subject, not by timestamp, and cannot see a deletion
    # Subtest: item 16: the writer credential in a legacy deployment fails the isolation check, holds writes, and rotation clears it
    ok 9 - item 16: the writer credential in a legacy deployment fails the isolation check, holds writes, and rotation clears it
    # Subtest: item 16 (documented limit): with F1 only, a legacy build that is handed a valid writer credential is not stopped
    ok 10 - item 16 (documented limit): with F1 only, a legacy build that is handed a valid writer credential is not stopped
    # Subtest: item 17: no recovery lifts the fence
        # Subtest: (a) a pre-activation build with only its legacy configuration cannot write
        ok 1 - (a) a pre-activation build with only its legacy configuration cannot write
        # Subtest: (b) rolling the application back leaves the fence in place and the check passes
        ok 2 - (b) rolling the application back leaves the fence in place and the check passes
        # Subtest: (d) with no audit-capable build available the state is WRITE HOLD and no other role gains write access
        ok 3 - (d) with no audit-capable build available the state is WRITE HOLD and no other role gains write access
        1..3
    ok 11 - item 17: no recovery lifts the fence
    1..11
ok 1 - WP-05 F1 write fence on real PostgreSQL
# Subtest: WP-05 effective-privilege negatives (specification 6.5 item 15)
    # Subtest: a legacy login role that is a member of a group role holding INSERT fails the check and holds writes
    ok 1 - a legacy login role that is a member of a group role holding INSERT fails the check and holds writes
    # Subtest: a NOINHERIT membership that can SET ROLE to a role holding write privileges fails the check and holds writes
    ok 2 - a NOINHERIT membership that can SET ROLE to a role holding write privileges fails the check and holds writes
    # Subtest: a write grant to PUBLIC fails the check and holds writes
    ok 3 - a write grant to PUBLIC fails the check and holds writes
    # Subtest: a column-level UPDATE grant fails the check and holds writes
    ok 4 - a column-level UPDATE grant fails the check and holds writes
    # Subtest: a legacy role that owns an Investigation table fails the check and holds writes
    ok 5 - a legacy role that owns an Investigation table fails the check and holds writes
    # Subtest: a legacy role that is a member of the owner of the tables fails the check and holds writes
    ok 6 - a legacy role that is a member of the owner of the tables fails the check and holds writes
    # Subtest: a legacy role that is a member of the writer role fails the check and holds writes
    ok 7 - a legacy role that is a member of the writer role fails the check and holds writes
    # Subtest: a default privilege granting write access on future tables fails the check and holds writes
    ok 8 - a default privilege granting write access on future tables fails the check and holds writes
    # Subtest: a legacy role that can execute a SECURITY DEFINER function writing the tables fails the check and holds writes
    ok 9 - a legacy role that can execute a SECURITY DEFINER function writing the tables fails the check and holds writes
    # Subtest: an undocumented superuser login role fails the check and holds writes
    ok 10 - an undocumented superuser login role fails the check and holds writes
    # Subtest: regression (finding 2): a NOLOGIN group that alone can execute a write-capable SECURITY DEFINER function, assumed with SET ROLE, is a write path
    ok 11 - regression (finding 2): a NOLOGIN group that alone can execute a write-capable SECURITY DEFINER function, assumed with SET ROLE, is a write path
    # Subtest: regression (finding 3): WRITE_HOLD must block every effective write path of the writer
        # Subtest: a direct write grant outside the least privileges: after WRITE_HOLD the writer cannot write, through separate connections
        ok 1 - a direct write grant outside the least privileges: after WRITE_HOLD the writer cannot write, through separate connections
        # Subtest: a write privilege inherited through a group membership: after WRITE_HOLD the writer cannot write, through separate connections
        ok 2 - a write privilege inherited through a group membership: after WRITE_HOLD the writer cannot write, through separate connections
        # Subtest: a write privilege reachable only by SET ROLE (inherit false): after WRITE_HOLD the writer cannot write, through separate connections
        ok 3 - a write privilege reachable only by SET ROLE (inherit false): after WRITE_HOLD the writer cannot write, through separate connections
        # Subtest: a failed suspension (nonexistent configured writer) is incomplete, and the real writer demonstrably keeps writing
        ok 4 - a failed suspension (nonexistent configured writer) is incomplete, and the real writer demonstrably keeps writing
        # Subtest: a verified writer suspension is not target-wide isolation while a legacy write path remains
        ok 5 - a verified writer suspension is not target-wide isolation while a legacy write path remains
        # Subtest: target-wide isolation with positive controls: writer denied, legacy denied, and re-activation restores the audited writer
        ok 6 - target-wide isolation with positive controls: writer denied, legacy denied, and re-activation restores the audited writer
        # Subtest: a post-hold verifyFence() exception is incomplete, never writer_suspended_only
        ok 7 - a post-hold verifyFence() exception is incomplete, never writer_suspended_only
        # Subtest: B1: a session that survives termination is detected and the writer is not reported suspended
        ok 8 - B1: a session that survives termination is detected and the writer is not reported suspended
        # Subtest: B2: an exception once activation has begun takes the hold path
            # Subtest: a real failure while granting leaves a writer that cannot connect (the login is enabled last)
            ok 1 - a real failure while granting leaves a writer that cannot connect (the login is enabled last)
            # Subtest: a failure in the final verification, after the login was enabled, ends in a verified hold
            ok 2 - a failure in the final verification, after the login was enabled, ends in a verified hold
            # Subtest: a failing hold attempt is reported as incomplete, never as isolation, and nothing is thrown
            ok 3 - a failing hold attempt is reported as incomplete, never as isolation, and nothing is thrown
            1..3
        ok 9 - B2: an exception once activation has begun takes the hold path
        # Subtest: a held writer can be activated again once the findings are removed
        ok 10 - a held writer can be activated again once the findings are removed
        1..10
    ok 12 - regression (finding 3): WRITE_HOLD must block every effective write path of the writer
    # Subtest: a role with no effective write path (SELECT only) passes
    ok 13 - a role with no effective write path (SELECT only) passes
    # Subtest: a legacy writer connecting as the table owner is caught before the split, and refused after it
    ok 14 - a legacy writer connecting as the table owner is caught before the split, and refused after it
    1..14
ok 2 - WP-05 effective-privilege negatives (specification 6.5 item 15)
# Subtest: WP-05 restore and PITR isolation (SI-10) on a separate restore server
    # Subtest: the restored catalogue really has a usable legacy login (so a rejection is not a restored role setting)
    ok 1 - the restored catalogue really has a usable legacy login (so a rejection is not a restored role setting)
# psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: FATAL:  pg_hba.conf rejects connection for host "[local]", user "restore_legacy", database "sdris_test_restore_ca99ef", no encryption
# psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: FATAL:  pg_hba.conf rejects connection for host "[local]", user "restore_legacy", database "sdris_test_restore_ca99ef", no encryption
# Password for user recovery_admin:
# psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: fe_sendauth: no password supplied
# psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: FATAL:  pg_hba.conf rejects connection for host "[local]", user "restore_legacy", database "sdris_test_restore_ca99ef", no encryption
# psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: FATAL:  pg_hba.conf rejects connection for host "[local]", user "restore_legacy", database "sdris_test_restore_ca99ef", no encryption
# Password for user recovery_admin:
# psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: fe_sendauth: no password supplied
    # Subtest: (a) during the isolated window a legacy reconnect and an application process, worker, scheduled job and pool are all rejected by the access rules
    ok 2 - (a) during the isolated window a legacy reconnect and an application process, worker, scheduled job and pool are all rejected by the access rules
    # Subtest: regression (finding 1): Unix-socket connections are not trusted: only the recovery administrator, with a password, during isolation
    ok 3 - regression (finding 1): Unix-socket connections are not trusted: only the recovery administrator, with a password, during isolation
    # Subtest: (b) sessions pointed at the old address never reach the restored target
    ok 4 - (b) sessions pointed at the old address never reach the restored target
    # Subtest: (c) F1 not re-established: the target stays isolated, no writer is released (WRITE HOLD)
    ok 5 - (c) F1 not re-established: the target stays isolated, no writer is released (WRITE HOLD)
    # Subtest: (c) F1 re-established but credential isolation not demonstrated: still isolated, WRITE HOLD
    ok 6 - (c) F1 re-established but credential isolation not demonstrated: still isolated, WRITE HOLD
# psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: FATAL:  pg_hba.conf rejects connection for host "[local]", user "restore_legacy", database "sdris_test_restore_ca99ef", no encryption
# Password for user recovery_admin:
# psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: fe_sendauth: no password supplied
# psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: FATAL:  pg_hba.conf rejects connection for host "[local]", user "restore_writer", database "sdris_test_restore_ca99ef", no encryption
    # Subtest: (d) after F1 is re-established and verified only the audited writer is released, and the positive control passes
    ok 7 - (d) after F1 is re-established and verified only the audited writer is released, and the positive control passes
    # Subtest: (e) a legacy reconnect after verification and release fails: at the access rules, and at login or 42501 when only F1 is left
    ok 8 - (e) a legacy reconnect after verification and release fails: at the access rules, and at login or 42501 when only F1 is left
    # Subtest: re-isolation failure after a release failure, on the real server: the exposure is reported, then really closed
    ok 9 - re-isolation failure after a release failure, on the real server: the exposure is reported, then really closed
    # Subtest: (f) isolation withdrawn before F1 is verified: the legacy reconnect is the failure; the procedure refuses, re-isolates and detects the write
    ok 10 - (f) isolation withdrawn before F1 is verified: the legacy reconnect is the failure; the procedure refuses, re-isolates and detects the write
    1..10
ok 3 - WP-05 restore and PITR isolation (SI-10) on a separate restore server
# Subtest: WP-05 UNKNOWN create outcomes (real PostgreSQL)
    # Subtest: item 9: a unique candidate that belongs to another operation stays UNKNOWN
        # Subtest: registerUut (no details at all)
        ok 1 - registerUut (no details at all)
        # Subtest: registerTestAttempt
        ok 2 - registerTestAttempt
        # Subtest: openCase
        ok 3 - openCase
        1..3
    ok 1 - item 9: a unique candidate that belongs to another operation stays UNKNOWN
    # Subtest: item 10: an absent record does not prove non-commit
        # Subtest: (a) a committed create with a lost acknowledgment is invisible to a search with a wrong correlation id or a narrow window
        ok 1 - (a) a committed create with a lost acknowledgment is invisible to a search with a wrong correlation id or a narrow window
        # Subtest: (b) a transaction held open and uncommitted while the search runs commits afterwards: the empty result was misleading
        ok 2 - (b) a transaction held open and uncommitted while the search runs commits afterwards: the empty result was misleading
        1..2
    ok 2 - item 10: an absent record does not prove non-commit
    # Subtest: item 11: affirmative evidence settles COMMITTED, and only it; nothing is resent
    ok 3 - item 11: affirmative evidence settles COMMITTED, and only it; nothing is resent
    # Subtest: item 13: the candidate query and the classification perform no writes (a SELECT-only role runs them)
    ok 4 - item 13: the candidate query and the classification perform no writes (a SELECT-only role runs them)
    # Subtest: item 12: the reconciliation tooling has no resubmission step, and a lost acknowledgment is never retried
    ok 5 - item 12: the reconciliation tooling has no resubmission step, and a lost acknowledgment is never retried
    # Subtest: item 20: only a settled NOT_COMMITTED permits a new command, which then goes through the normal contract with its own audit row
    ok 6 - item 20: only a settled NOT_COMMITTED permits a new command, which then goes through the normal contract with its own audit row
    1..6
ok 4 - WP-05 UNKNOWN create outcomes (real PostgreSQL)
# Subtest: WP-05 atomic State-change Audit (real PostgreSQL, separate-connection inspection)
    # Subtest: AC-3: each command writes exactly one audit row whose content and persisted timestamp match the domain row
    ok 1 - AC-3: each command writes exactly one audit row whose content and persisted timestamp match the domain row
    # Subtest: AC-4: rollback after a failing audit write leaves neither the state change nor an audit row
        # Subtest: 1. a real SQL failure (a violated check constraint) after the domain writes: registerUut throws and writes nothing
        ok 1 - 1. a real SQL failure (a violated check constraint) after the domain writes: registerUut throws and writes nothing
        # Subtest: 1. a real SQL failure (a violated check constraint) after the domain writes: registerTestAttempt throws and writes nothing
        ok 2 - 1. a real SQL failure (a violated check constraint) after the domain writes: registerTestAttempt throws and writes nothing
        # Subtest: 1. a real SQL failure (a violated check constraint) after the domain writes: openCase throws and writes nothing
        ok 3 - 1. a real SQL failure (a violated check constraint) after the domain writes: openCase throws and writes nothing
        # Subtest: 1. a real SQL failure (a violated check constraint) after the domain writes: linkAttempt throws and writes nothing
        ok 4 - 1. a real SQL failure (a violated check constraint) after the domain writes: linkAttempt throws and writes nothing
        # Subtest: 2. a failure at COMMIT after a successful audit insertion (deferred constraint trigger): registerUut throws and writes nothing
        ok 5 - 2. a failure at COMMIT after a successful audit insertion (deferred constraint trigger): registerUut throws and writes nothing
        # Subtest: 2. a failure at COMMIT after a successful audit insertion (deferred constraint trigger): registerTestAttempt throws and writes nothing
        ok 6 - 2. a failure at COMMIT after a successful audit insertion (deferred constraint trigger): registerTestAttempt throws and writes nothing
        # Subtest: 2. a failure at COMMIT after a successful audit insertion (deferred constraint trigger): openCase throws and writes nothing
        ok 7 - 2. a failure at COMMIT after a successful audit insertion (deferred constraint trigger): openCase throws and writes nothing
        # Subtest: 2. a failure at COMMIT after a successful audit insertion (deferred constraint trigger): linkAttempt throws and writes nothing
        ok 8 - 2. a failure at COMMIT after a successful audit insertion (deferred constraint trigger): linkAttempt throws and writes nothing
        # Subtest: 3. a wrapper that calls the real adapter and then throws rolls everything back
        ok 9 - 3. a wrapper that calls the real adapter and then throws rolls everything back
        # Subtest: 4. a failing audit port (throws before any insert) rolls the state change back
        ok 10 - 4. a failing audit port (throws before any insert) rolls the state change back
        # Subtest: 5. the service passes the transaction token of its own callback to the repository and the writer, in every unit
        ok 11 - 5. the service passes the transaction token of its own callback to the repository and the writer, in every unit
        1..11
    ok 2 - AC-4: rollback after a failing audit write leaves neither the state change nor an audit row
    # Subtest: AC-5: a matching duplicate link changes nothing and writes no audit row, including at version 2147483647
    ok 3 - AC-5: a matching duplicate link changes nothing and writes no audit row, including at version 2147483647
    # Subtest: rejected operations write no audit row on real PostgreSQL (conflict, exhaustion, validation, missing entity, authorization)
    ok 4 - rejected operations write no audit row on real PostgreSQL (conflict, exhaustion, validation, missing entity, authorization)
    # Subtest: AC-6b: concurrent linking with the audit writer active
        # Subtest: two links against the same version: one winner, one conflict, exactly one attempt_linked row (the winner)
        ok 1 - two links against the same version: one winner, one conflict, exactly one attempt_linked row (the winner)
        # Subtest: the boundary race at version 2147483646: one winner at 2147483647, one conflict, one audit row
        ok 2 - the boundary race at version 2147483646: one winner at 2147483647, one conflict, one audit row
        # Subtest: identical concurrent requests produce one link and one audit row
        ok 3 - identical concurrent requests produce one link and one audit row
        # Subtest: a request whose audit write fails leaves no row, and the other request commits with its own single row (either start order)
        ok 4 - a request whose audit write fails leaves no row, and the other request commits with its own single row (either start order)
        1..4
    ok 5 - AC-6b: concurrent linking with the audit writer active
    # Subtest: 6.5 item 8 and 12: a lost commit acknowledgment is thrown, never retried
        # Subtest: the command throws, the rows exist, a link replay conflicts, a create replay duplicates, and nothing is resubmitted
        ok 1 - the command throws, the rows exist, a link replay conflicts, a create replay duplicates, and nothing is resubmitted
        # Subtest: a unit that rolled back before the loss leaves zero entities and zero audit rows, still without retry
        ok 2 - a unit that rolled back before the loss leaves zero entities and zero audit rows, still without retry
        1..2
    ok 6 - 6.5 item 8 and 12: a lost commit acknowledgment is thrown, never retried
    1..6
ok 5 - WP-05 atomic State-change Audit (real PostgreSQL, separate-connection inspection)
# Subtest: WP-04 Investigation audit persistence (isolated PostgreSQL)
    # Subtest: fails readiness for a disabled trigger and passes when restored
    ok 1 - fails readiness for a disabled trigger and passes when restored
    # Subtest: rejects missing, unknown and ended tokens without falling back to the pool
    ok 2 - rejects missing, unknown and ended tokens without falling back to the pool
    # Subtest: enforces Phase 1 metadata, action subjects, details and the case foreign key
    ok 3 - enforces Phase 1 metadata, action subjects, details and the case foreign key
    # Subtest: rolls back domain writes when PostgreSQL rejects the subsequent audit insert
    ok 4 - rolls back domain writes when PostgreSQL rejects the subsequent audit insert
    # Subtest: rolls back domain and audit rows after insertion, including on a deferred commit failure
    ok 5 - rolls back domain and audit rows after insertion, including on a deferred commit failure
    # Subtest: commits all four entry shapes and rejects row updates, deletes and table truncation
    ok 6 - commits all four entry shapes and rejects row updates, deletes and table truncation
    1..6
ok 6 - WP-04 Investigation audit persistence (isolated PostgreSQL)
1..6
# tests 91
# suites 16
# pass 91
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 17687.8345

> @sdris/api@0.0.0 test:integration /repo/apps/api
> tsx --conditions=sdris-source --test --test-concurrency=1 "src/**/*.integration.test.ts"

TAP version 13
# Subtest: contract drift guards (runtime part)
    # Subtest: the catalogue lists exactly the 15 published error codes, all in the investigation namespace
    ok 1 - the catalogue lists exactly the 15 published error codes, all in the investigation namespace
    # Subtest: the forbidden-field scan finds a handle, a permission list or a stack anywhere in a payload
    ok 2 - the forbidden-field scan finds a handle, a permission list or a stack anywhere in a payload
    1..2
ok 1 - contract drift guards (runtime part)
# Subtest: contract conformance of real results (real PostgreSQL, test-local checks only)
    # Subtest: every successful operation fits the contract, and absence is ok(null) on the wire
    ok 1 - every successful operation fits the contract, and absence is ok(null) on the wire
    # Subtest: absent optional properties are omitted on the wire, never null
    ok 2 - absent optional properties are omitted on the wire, never null
    # Subtest: every one of the 15 error codes comes out of the real service in the shape the allowlist names
    ok 3 - every one of the 15 error codes comes out of the real service in the shape the allowlist names
    # Subtest: the duplicate attempt and case codes also fit
    ok 4 - the duplicate attempt and case codes also fit
    # Subtest: all 15 codes were observed in this run (the repository conflict variant is covered by types only)
    ok 5 - all 15 codes were observed in this run (the repository conflict variant is covered by types only)
    1..5
ok 2 - contract conformance of real results (real PostgreSQL, test-local checks only)
# G1 observed (ids / service clock / issuer clock / security events / audit rows):
#   registerUut.success step 1: outcome=ok ids=2 clock=1 issuerClock=2 security=0 audit=1
#   registerUut.duplicate_id step 1: outcome=ok ids=2 clock=1 issuerClock=2 security=0 audit=1
#   registerUut.duplicate_id step 2: outcome=investigation.uut_already_exists ids=2 clock=1 issuerClock=2 security=0 audit=0
#   registerUut.permission_denied step 1: outcome=investigation.permission_denied ids=0 clock=1 issuerClock=2 security=1 audit=0
#   registerUut.unauthenticated step 1: outcome=investigation.unauthenticated ids=0 clock=1 issuerClock=0 security=1 audit=0
#   registerUut.invalid_correlation step 1: outcome=investigation.invalid_request_context ids=0 clock=1 issuerClock=2 security=1 audit=0
#   getUut.present step 1: outcome=ok:present ids=0 clock=0 issuerClock=2 security=0 audit=0
#   getUut.absent step 1: outcome=ok:absent ids=0 clock=0 issuerClock=2 security=0 audit=0
#   getTestAttempt.present step 1: outcome=ok:present ids=0 clock=0 issuerClock=2 security=0 audit=0
#   getCase.present step 1: outcome=ok:present ids=0 clock=0 issuerClock=2 security=0 audit=0
#   registerTestAttempt.success step 1: outcome=ok ids=2 clock=1 issuerClock=2 security=0 audit=1
#   registerTestAttempt.invalid_stage step 1: outcome=investigation.invalid_test_stage ids=0 clock=0 issuerClock=2 security=0 audit=0
#   registerTestAttempt.uut_not_found step 1: outcome=investigation.uut_not_found ids=0 clock=0 issuerClock=2 security=0 audit=0
#   registerTestAttempt.permission_denied step 1: outcome=investigation.permission_denied ids=0 clock=1 issuerClock=2 security=1 audit=0
#   registerTestAttempt.duplicate_id step 1: outcome=ok ids=2 clock=1 issuerClock=2 security=0 audit=1
#   registerTestAttempt.duplicate_id step 2: outcome=investigation.attempt_already_exists ids=2 clock=1 issuerClock=2 security=0 audit=0
#   openCase.success step 1: outcome=ok ids=2 clock=1 issuerClock=2 security=0 audit=1
#   openCase.uut_not_found step 1: outcome=investigation.uut_not_found ids=0 clock=0 issuerClock=2 security=0 audit=0
#   openCase.permission_denied step 1: outcome=investigation.permission_denied ids=0 clock=1 issuerClock=2 security=1 audit=0
#   openCase.duplicate_id step 1: outcome=ok ids=2 clock=1 issuerClock=2 security=0 audit=1
#   openCase.duplicate_id step 2: outcome=investigation.case_already_exists ids=2 clock=1 issuerClock=2 security=0 audit=0
#   linkAttempt.new_link step 1: outcome=ok ids=1 clock=1 issuerClock=2 security=0 audit=1
#   linkAttempt.idempotent step 1: outcome=ok:created=false ids=0 clock=1 issuerClock=2 security=0 audit=0
#   linkAttempt.service_conflict step 1: outcome=investigation.concurrency_conflict ids=0 clock=1 issuerClock=2 security=0 audit=0
#   linkAttempt.invalid_role step 1: outcome=investigation.invalid_link_role ids=0 clock=0 issuerClock=2 security=0 audit=0
#   linkAttempt.invalid_expected_version step 1: outcome=investigation.invalid_expected_version ids=0 clock=1 issuerClock=2 security=0 audit=0
#   linkAttempt.case_not_found step 1: outcome=investigation.case_not_found ids=0 clock=0 issuerClock=2 security=0 audit=0
#   linkAttempt.attempt_not_found step 1: outcome=investigation.attempt_not_found ids=0 clock=0 issuerClock=2 security=0 audit=0
#   linkAttempt.uut_mismatch step 1: outcome=investigation.uut_mismatch ids=0 clock=1 issuerClock=2 security=0 audit=0
#   linkAttempt.version_exhausted step 1: outcome=investigation.version_exhausted ids=0 clock=1 issuerClock=2 security=0 audit=0
#   linkAttempt.permission_denied step 1: outcome=investigation.permission_denied ids=0 clock=1 issuerClock=2 security=1 audit=0
#   linkAttempt.unauthenticated step 1: outcome=investigation.unauthenticated ids=0 clock=1 issuerClock=0 security=1 audit=0
# G1 details storage (registerUut.success): {"sqlNull":true,"jsonType":null,"row":{"audit_id":"0190a5b1-0000-7000-8000-100000000101","action":"investigation.uut_registered","actor_type":"Actor","actor_id":"0190a5b0-0000-7000-8000-00000000f001","actor_kind":"HUMAN","subject_type":"UUT","subject_id":"0190a5b1-0000-7000-8000-100000000100","case_id":null,"occurred_at":"2026-01-01T00:01:40.000Z","correlation_id":"0190a5b2-0000-4000-8000-000000000001","causation_id":null,"source":"test","schema_version":1,"details":null,"details_sql_null":true,"details_json_type":null}}
# G1 databases: sdris_test_0dc96e95(registerUut.success) dropped=true, sdris_test_f3794606(registerUut.duplicate_id) dropped=true, sdris_test_2714cc99(registerUut.permission_denied) dropped=true, sdris_test_8ba77794(registerUut.unauthenticated) dropped=true, sdris_test_5ad2b582(registerUut.invalid_correlation) dropped=true, sdris_test_4ba5ebf3(getUut.present) dropped=true, sdris_test_8c71d935(getUut.absent) dropped=true, sdris_test_75c23d37(getTestAttempt.present) dropped=true, sdris_test_046abbf5(getCase.present) dropped=true, sdris_test_79031506(registerTestAttempt.success) dropped=true, sdris_test_962f2b6e(registerTestAttempt.invalid_stage) dropped=true, sdris_test_b700db99(registerTestAttempt.uut_not_found) dropped=true, sdris_test_c5a2f083(registerTestAttempt.permission_denied) dropped=true, sdris_test_bff6cd4f(registerTestAttempt.duplicate_id) dropped=true, sdris_test_cd442cf7(openCase.success) dropped=true, sdris_test_d1b11615(openCase.uut_not_found) dropped=true, sdris_test_ce5e0c61(openCase.permission_denied) dropped=true, sdris_test_9f873dee(openCase.duplicate_id) dropped=true, sdris_test_5ec4d450(linkAttempt.new_link) dropped=true, sdris_test_c2b775ad(linkAttempt.idempotent) dropped=true, sdris_test_f6898cb0(linkAttempt.service_conflict) dropped=true, sdris_test_a7d850f7(linkAttempt.invalid_role) dropped=true, sdris_test_766ba805(linkAttempt.invalid_expected_version) dropped=true, sdris_test_f731b836(linkAttempt.case_not_found) dropped=true, sdris_test_efed3eee(linkAttempt.attempt_not_found) dropped=true, sdris_test_63b7c5b9(linkAttempt.uut_mismatch) dropped=true, sdris_test_88b825aa(linkAttempt.version_exhausted) dropped=true, sdris_test_4923a758(linkAttempt.permission_denied) dropped=true, sdris_test_08af287b(linkAttempt.unauthenticated) dropped=true
# G1 informational wall time for 29 cases: 1968 ms (not a G4 measurement)
# Subtest: S0-09 WP-A G1: id and clock consumption characterization (real PostgreSQL)
    # Subtest: observes every path and reports each divergence from the source-reading hypothesis
    ok 1 - observes every path and reports each divergence from the source-reading hypothesis
    # Subtest: keeps the issuer clock separate from the service clock
    ok 2 - keeps the issuer clock separate from the service clock
    # Subtest: a strict script refuses a reading beyond the script
    ok 3 - a strict script refuses a reading beyond the script
    # Subtest: seeds the exact S0-08 entity states and leaves no audit row
    ok 4 - seeds the exact S0-08 entity states and leaves no audit row
    # Subtest: every database this run created is gone
    ok 5 - every database this run created is gone
    1..5
ok 3 - S0-09 WP-A G1: id and clock consumption characterization (real PostgreSQL)
# Subtest: S0-09 WP-G1 D10 deviating-executor negative controls (real PostgreSQL)
    # Subtest: has the controls it claims: unique, on catalogued scenarios, in several distinct error classes
    ok 1 - has the controls it claims: unique, on catalogued scenarios, in several distinct error classes
# D10 RU-01 [wrong result field] rejected with 1: L2 $.steps[0].payload.createdAt
    # Subtest: RU-01: a wrong result field (createdAt) is rejected for exactly the stated reason, and the normal executor passes
    ok 2 - RU-01: a wrong result field (createdAt) is rejected for exactly the stated reason, and the normal executor passes
# D10 LA-01 [wrong version] rejected with 1: L2 $.steps[0].payload.version
    # Subtest: LA-01: a wrong version in the result is rejected for exactly the stated reason, and the normal executor passes
    ok 3 - LA-01: a wrong version in the result is rejected for exactly the stated reason, and the normal executor passes
# D10 RU-01 [dropped write] rejected with 6: L3 $.steps[0].audit[0]; L4 $.persisted.auditTotal; L4 $.persisted.uutCount; SCRIPT $.script.clock[0]; SCRIPT $.script.ids[0]; SCRIPT $.script.ids[1]
    # Subtest: RU-01: a dropped write hidden by a perfect-looking result is rejected for exactly the stated reason, and the normal executor passes
    ok 4 - RU-01: a dropped write hidden by a perfect-looking result is rejected for exactly the stated reason, and the normal executor passes
# D10 RU-01 [extra write] rejected with 6: L3 $.steps[0].audit[1]; L4 $.persisted.auditTotal; L4 $.persisted.uutCount; SCRIPT $.script.clock[1]; SCRIPT $.script.ids[2]; SCRIPT $.script.ids[3]
    # Subtest: RU-01: an extra write behind a correct first result is rejected for exactly the stated reason, and the normal executor passes
    ok 5 - RU-01: an extra write behind a correct first result is rejected for exactly the stated reason, and the normal executor passes
# D10 RU-01 [wrong principal] rejected with 11: L1 $.steps[0].outcome; L2 $.steps[0].payload.createdAt; L2 $.steps[0].payload.hostname; L2 $.steps[0].payload.id; L2 $.steps[0].payload.requiredPermission; L2 $.steps[0].payload.serialNumber; L3 $.steps[0].audit[0]; L4 $.persisted.auditTotal; L4 $.persisted.uutCount; SCRIPT $.script.ids[0]; SCRIPT $.script.ids[1]
    # Subtest: RU-01: the wrong principal (a reader instead of the engineer) is rejected for exactly the stated reason, and the normal executor passes
    ok 6 - RU-01: the wrong principal (a reader instead of the engineer) is rejected for exactly the stated reason, and the normal executor passes
# D10 RU-01 [wrong audit column] rejected with 1: L3 $.steps[0].audit[0].correlationId
    # Subtest: RU-01: a wrong correlation id on the committed audit row is rejected for exactly the stated reason, and the normal executor passes
    ok 7 - RU-01: a wrong correlation id on the committed audit row is rejected for exactly the stated reason, and the normal executor passes
# D10 GC-03 [reordered result] rejected with 6: L2 $.steps[0].payload.links[0].attemptId; L2 $.steps[0].payload.links[0].linkedAt; L2 $.steps[0].payload.links[0].role; L2 $.steps[0].payload.links[1].attemptId; L2 $.steps[0].payload.links[1].linkedAt; L2 $.steps[0].payload.links[1].role
    # Subtest: GC-03: links returned in the wrong order is rejected for exactly the stated reason, and the normal executor passes
    ok 8 - GC-03: links returned in the wrong order is rejected for exactly the stated reason, and the normal executor passes
# D10 RU-01 [dropped audit row in the output] rejected with 1: L3 $.steps[0].audit[0]
    # Subtest: RU-01: the committed audit row missing from the executor output is rejected for exactly the stated reason, and the normal executor passes
    ok 9 - RU-01: the committed audit row missing from the executor output is rejected for exactly the stated reason, and the normal executor passes
# D10 GC-03 [reordered persisted state] rejected with 6: L4 $.persisted.links[0].attemptId; L4 $.persisted.links[0].linkedAt; L4 $.persisted.links[0].role; L4 $.persisted.links[1].attemptId; L4 $.persisted.links[1].linkedAt; L4 $.persisted.links[1].role
    # Subtest: GC-03: the persisted links reordered in the executor output is rejected for exactly the stated reason, and the normal executor passes
    ok 10 - GC-03: the persisted links reordered in the executor output is rejected for exactly the stated reason, and the normal executor passes
    # Subtest: a deviation that changes nothing is not rejected: the controls do not fail by construction
    ok 11 - a deviation that changes nothing is not rejected: the controls do not fail by construction
# D10 databases created and dropped: 19
    # Subtest: every database of the controls is gone
    ok 12 - every database of the controls is gone
    1..12
ok 4 - S0-09 WP-G1 D10 deviating-executor negative controls (real PostgreSQL)
# timeout path: writer pool errors recorded: Connection terminated unexpectedly | Connection terminated unexpectedly
# Subtest: S0-09 WP-G3-F1 LA-12 race helper: the results-timeout path (real PostgreSQL)
    # Subtest: a deterministic results timeout is a reported failure that ends only the writers, crashes nothing and cleans up
    ok 1 - a deterministic results timeout is a reported failure that ends only the writers, crashes nothing and cleans up
    1..1
ok 5 - S0-09 WP-G3-F1 LA-12 race helper: the results-timeout path (real PostgreSQL)
# Subtest: S0-09 WP-F2 replay and seeded shuffle (real PostgreSQL, one database per scenario per pass)
    # Subtest: the catalogue is the 46 S0-08 scenarios, exactly
    ok 1 - the catalogue is the 46 S0-08 scenarios, exactly
    # Subtest: original pass: every scenario satisfies its Golden Expectation, in catalogue order
    ok 2 - original pass: every scenario satisfies its Golden Expectation, in catalogue order
# shuffle seed 20261201; order: RU-06 LA-11 RA-01 LA-01 LA-04 GU-04 LA-05 RU-07 GC-01 OC-03 RA-03 RU-03 LA-13 RA-02 LA-10 RA-08 LA-08 LA-07e RU-05 OC-04 LA-09 LA-07d GU-02 LA-14 RA-06 LA-12 RA-04 GC-03 GU-01 OC-02 LA-07a GA-01 RA-05 LA-07c GC-02 LA-03 RU-04 RU-01 LA-06 LA-07b RU-02 RA-07 LA-02 OC-01 GU-03 GA-02
    # Subtest: replay pass: the same order again, byte-equal for the 45 ordinary scenarios, a complete branch for LA-12
    ok 3 - replay pass: the same order again, byte-equal for the 45 ordinary scenarios, a complete branch for LA-12
    # Subtest: shuffled pass: a recorded seeded permutation, compared with the original by scenario id
    ok 4 - shuffled pass: a recorded seeded permutation, compared with the original by scenario id
# golden replay cost: original 3106 ms (46 databases, LA-12 winner A); replay 2935 ms (46 databases, LA-12 winner B); shuffle 2884 ms (46 databases, LA-12 winner A); databases created and dropped in total 138; passes sum 8925 ms
    # Subtest: every database of the three passes is gone, and the cost is reported
    ok 5 - every database of the three passes is gone, and the cost is reported
    1..5
ok 6 - S0-09 WP-F2 replay and seeded shuffle (real PostgreSQL, one database per scenario per pass)
# Subtest: S0-09 golden scenarios, Tier D, C and V (WP-C1 to WP-D) (real PostgreSQL, one database each)
    # Subtest: selects exactly the authorized scenarios, each declared by S0-08 and none the race
    ok 1 - selects exactly the authorized scenarios, each declared by S0-08 and none the race
    # Subtest: RU-01: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 2 - RU-01: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: GU-01: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 3 - GU-01: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: GU-02: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 4 - GU-02: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RU-04: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 5 - RU-04: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: OC-01: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 6 - OC-01: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-01: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 7 - LA-01: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RU-02: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 8 - RU-02: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RU-03: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 9 - RU-03: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RU-05: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 10 - RU-05: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RU-06: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 11 - RU-06: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: GU-03: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 12 - GU-03: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: GU-04: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 13 - GU-04: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: GA-01: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 14 - GA-01: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: GA-02: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 15 - GA-02: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RA-01: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 16 - RA-01: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RA-02: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 17 - RA-02: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RA-03: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 18 - RA-03: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RA-04: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 19 - RA-04: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RA-05: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 20 - RA-05: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RA-06: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 21 - RA-06: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RA-07: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 22 - RA-07: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: GC-01: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 23 - GC-01: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: GC-02: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 24 - GC-02: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: GC-03: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 25 - GC-03: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: OC-02: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 26 - OC-02: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: OC-03: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 27 - OC-03: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-06: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 28 - LA-06: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-08: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 29 - LA-08: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-09: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 30 - LA-09: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-10: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 31 - LA-10: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-13: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 32 - LA-13: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-14: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 33 - LA-14: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-02: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 34 - LA-02: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-03: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 35 - LA-03: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-04: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 36 - LA-04: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-05: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 37 - LA-05: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-07a: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 38 - LA-07a: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-07b: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 39 - LA-07b: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-07c: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 40 - LA-07c: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-07d: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 41 - LA-07d: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-07e: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 42 - LA-07e: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RU-07: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 43 - RU-07: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: RA-08: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 44 - RA-08: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: OC-04: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 45 - OC-04: L1 to L4, the complete audit delta and the exact id and clock readings
    # Subtest: LA-11: L1 to L4, the complete audit delta and the exact id and clock readings
    ok 46 - LA-11: L1 to L4, the complete audit delta and the exact id and clock readings
# LA-12 winner B, barrier 2 polls in 13 ms, 88 ms in total
    # Subtest: LA-12: one race, both identified writers at the lock barrier, exactly one complete winner branch
    ok 47 - LA-12: one race, both identified writers at the lock barrier, exactly one complete winner branch
# golden databases: sdris_test_c185463f(RU-01) dropped=true, sdris_test_6655313e(GU-01) dropped=true, sdris_test_2b9219e2(GU-02) dropped=true, sdris_test_6d572668(RU-04) dropped=true, sdris_test_b371d85c(OC-01) dropped=true, sdris_test_61670e78(LA-01) dropped=true, sdris_test_93e8ba19(RU-02) dropped=true, sdris_test_f310014a(RU-03) dropped=true, sdris_test_223d604c(RU-05) dropped=true, sdris_test_0672c29a(RU-06) dropped=true, sdris_test_92454faf(GU-03) dropped=true, sdris_test_1aa21e96(GU-04) dropped=true, sdris_test_0527e317(GA-01) dropped=true, sdris_test_c81db480(GA-02) dropped=true, sdris_test_2b6bd3ed(RA-01) dropped=true, sdris_test_7e13a554(RA-02) dropped=true, sdris_test_e7251e75(RA-03) dropped=true, sdris_test_3ae00e13(RA-04) dropped=true, sdris_test_2f30cf1c(RA-05) dropped=true, sdris_test_193a341f(RA-06) dropped=true, sdris_test_261dad2d(RA-07) dropped=true, sdris_test_51e109ce(GC-01) dropped=true, sdris_test_2bc492d3(GC-02) dropped=true, sdris_test_a7a59a37(GC-03) dropped=true, sdris_test_bc1fbeeb(OC-02) dropped=true, sdris_test_7910e9bf(OC-03) dropped=true, sdris_test_37a0ee53(LA-06) dropped=true, sdris_test_472655d2(LA-08) dropped=true, sdris_test_a27bf59d(LA-09) dropped=true, sdris_test_d474f807(LA-10) dropped=true, sdris_test_a9f02cd5(LA-13) dropped=true, sdris_test_0749dc72(LA-14) dropped=true, sdris_test_1dfbd181(LA-02) dropped=true, sdris_test_49fa0c03(LA-03) dropped=true, sdris_test_746ec35a(LA-04) dropped=true, sdris_test_f2b74e77(LA-05) dropped=true, sdris_test_2c85312e(LA-07a) dropped=true, sdris_test_ebc35e7b(LA-07b) dropped=true, sdris_test_02098f99(LA-07c) dropped=true, sdris_test_6884b45c(LA-07d) dropped=true, sdris_test_5b4f8549(LA-07e) dropped=true, sdris_test_5d5f8013(RU-07) dropped=true, sdris_test_80df7f68(RA-08) dropped=true, sdris_test_f3bad482(OC-04) dropped=true, sdris_test_75f35914(LA-11) dropped=true, sdris_test_1225d930(LA-12) dropped=true
    # Subtest: every database this run created is gone
    ok 48 - every database this run created is gone
    1..48
ok 7 - S0-09 golden scenarios, Tier D, C and V (WP-C1 to WP-D) (real PostgreSQL, one database each)
# Subtest: S0-09 WP-E1 LA-12 concurrency characterization (one bounded attempt)
ok 8 - S0-09 WP-E1 LA-12 concurrency characterization (one bounded attempt) # SKIP set SDRIS_GOLDEN_RACE_CHARACTERIZATION=1 to run the single authorized characterization
# Subtest: S0-09 WP-E2 G5 feasibility: 20 consecutive isolated LA-12 runs
ok 9 - S0-09 WP-E2 G5 feasibility: 20 consecutive isolated LA-12 runs # SKIP set SDRIS_GOLDEN_G5_FEASIBILITY=1 to run the 20-run feasibility entry
# Subtest: AC-13a authenticated reads on real PostgreSQL (integrated acceptance)
    # Subtest: successful reads and absence write no audit record and change nothing
    ok 1 - successful reads and absence write no audit record and change nothing
    # Subtest: rejected reads return an AccessError, emit exactly one security event each, reach the database not at all and write no audit record
    ok 2 - rejected reads return an AccessError, emit exactly one security event each, reach the database not at all and write no audit record
    # Subtest: authorization stays enforced: writes need their own permission, each denial is logged once and writes nothing
    ok 3 - authorization stays enforced: writes need their own permission, each denial is logged once and writes nothing
    1..3
ok 10 - AC-13a authenticated reads on real PostgreSQL (integrated acceptance)
# Subtest: audit activation through the apps/api composition root (real PostgreSQL)
    # Subtest: the composition root fixes the audit source to api and writes the audit row with the issuer actor
    ok 1 - the composition root fixes the audit source to api and writes the audit row with the issuer actor
    # Subtest: item 7: with the audit table unavailable every mutation throws and writes nothing, and reads still work
    ok 2 - item 7: with the audit table unavailable every mutation throws and writes nothing, and reads still work
    # Subtest: item 6: a database without the audit shape is refused at startup and receives no write
    ok 3 - item 6: a database without the audit shape is refused at startup and receives no write
    # Subtest: a missing trigger is refused at startup, and the refusal is not remembered once the schema is repaired
    ok 4 - a missing trigger is refused at startup, and the refusal is not remembered once the schema is repaired
    1..4
ok 11 - audit activation through the apps/api composition root (real PostgreSQL)
# Subtest: Investigation links through the apps/api composition root (real PostgreSQL)
    # Subtest: UUT and TestAttempt persistence
        # Subtest: stores external identifiers exactly as supplied, and allows duplicates (not unique)
        ok 1 - stores external identifiers exactly as supplied, and allows duplicates (not unique)
        # Subtest: keeps both identifiers optional and distinguishes an empty string from an absent value
        ok 2 - keeps both identifiers optional and distinguishes an empty string from an absent value
        # Subtest: persists the timestamps of one injected application clock as UTC instants, and commands cannot override them
        ok 3 - persists the timestamps of one injected application clock as UTC instants, and commands cannot override them
        # Subtest: returns undefined for an unknown UUT
        ok 4 - returns undefined for an unknown UUT
        # Subtest: registers an attempt with stage and an optional, non-unique external execution reference
        ok 5 - registers an attempt with stage and an optional, non-unique external execution reference
        # Subtest: rejects an invalid stage before anything is written
        ok 6 - rejects an invalid stage before anything is written
        # Subtest: reports an unknown UUT for an attempt or a case and writes nothing
        ok 7 - reports an unknown UUT for an attempt or a case and writes nothing
        # Subtest: is also enforced by the database: stage vocabulary, UUT foreign keys
        ok 8 - is also enforced by the database: stage vocabulary, UUT foreign keys
        # Subtest: refuses a duplicate id for a UUT and for an attempt, keeping the original
        ok 9 - refuses a duplicate id for a UUT and for an attempt, keeping the original
        # Subtest: keeps UUT, attempt and link rows immutable (database trigger)
        ok 10 - keeps UUT, attempt and link rows immutable (database trigger)
        1..10
    ok 1 - UUT and TestAttempt persistence
    # Subtest: linking
        # Subtest: links an attempt, increments the version and reads the link back with its role and linked_at
        ok 1 - links an attempt, increments the version and reads the link back with its role and linked_at
        # Subtest: is idempotent: an identical repeat changes nothing, not even the version or linked_at
        ok 2 - is idempotent: an identical repeat changes nothing, not even the version or linked_at
        # Subtest: permits several roles for one case-attempt pair and several INITIAL_FAILURE links
        ok 3 - permits several roles for one case-attempt pair and several INITIAL_FAILURE links
        # Subtest: is many-to-many: one attempt can be linked to several cases and a case to several attempts
        ok 4 - is many-to-many: one attempt can be linked to several cases and a case to several attempts
        # Subtest: returns links in deterministic order: registered_at, then attempt id, then role, even when timestamps are identical
        ok 5 - returns links in deterministic order: registered_at, then attempt id, then role, even when timestamps are identical
        # Subtest: matching version and identical link: idempotent success, version and stored link untouched
        ok 6 - matching version and identical link: idempotent success, version and stored link untouched
        # Subtest: stale version beats idempotency: the identical, already existing link still gets concurrency_conflict
        ok 7 - stale version beats idempotency: the identical, already existing link still gets concurrency_conflict
        # Subtest: a stale version for a new link is a conflict that stores nothing; a version from the future is one too
        ok 8 - a stale version for a new link is a conflict that stores nothing; a version from the future is one too
        # Subtest: checks existence and same-UUT ownership before the version: a stale cross-UUT request is uut_mismatch
        ok 9 - checks existence and same-UUT ownership before the version: a stale cross-UUT request is uut_mismatch
        # Subtest: reports an unknown case or attempt and writes nothing
        ok 10 - reports an unknown case or attempt and writes nothing
        # Subtest: characterisation: role, case, attempt and same-UUT errors win over any expectedVersion and write nothing
        ok 11 - characterisation: role, case, attempt and same-UUT errors win over any expectedVersion and write nothing
        # Subtest: characterisation: at the maximum stored version a matching duplicate is an idempotent success and a stale value is a service-shape conflict
        ok 12 - characterisation: at the maximum stored version a matching duplicate is an idempotent success and a stale value is a service-shape conflict
        # Subtest: rejects every malformed expectedVersion with the exact contract, writes nothing and echoes nothing
        ok 13 - rejects every malformed expectedVersion with the exact contract, writes nothing and echoes nothing
        # Subtest: rejects an omitted expectedVersion like undefined, after the earlier checks
        ok 14 - rejects an omitted expectedVersion like undefined, after the earlier checks
        # Subtest: an invalid value on a valid request is rejected even when the identical link exists; a valid stale value is still a conflict
        ok 15 - an invalid value on a valid request is rejected even when the identical link exists; a valid stale value is still a conflict
        # Subtest: version exhaustion
            # Subtest: refuses a new link at the maximum version before any write; PostgreSQL never raises 22003 and the column is unchanged
            ok 1 - refuses a new link at the maximum version before any write; PostgreSQL never raises 22003 and the column is unchanged
            # Subtest: at the maximum a matching duplicate is ok with created false, a stale value is a service-shape conflict, MAX + 1 is invalid input
            ok 2 - at the maximum a matching duplicate is ok with created false, a stale value is a service-shape conflict, MAX + 1 is invalid input
            # Subtest: sequential boundary: MAX - 1 to MAX succeeds, the next different link is exhausted, a repeat of the first request is a conflict
            ok 3 - sequential boundary: MAX - 1 to MAX succeeds, the next different link is exhausted, a repeat of the first request is a conflict
            1..3
        ok 16 - version exhaustion
        1..16
    ok 2 - linking
    # Subtest: same-UUT protection
        # Subtest: rejects a cross-UUT link through the whole stack and stores nothing
        ok 1 - rejects a cross-UUT link through the whole stack and stores nothing
        # Subtest: is also enforced by the database: forged links with a mismatching UUT violate the composite keys
        ok 2 - is also enforced by the database: forged links with a mismatching UUT violate the composite keys
        # Subtest: refuses a link whose case or attempt does not exist (foreign keys)
        ok 3 - refuses a link whose case or attempt does not exist (foreign keys)
        1..3
    ok 3 - same-UUT protection
    # Subtest: link uniqueness and vocabulary (database)
        # Subtest: enforces unique (case_id, attempt_id, role) and the role vocabulary
        ok 1 - enforces unique (case_id, attempt_id, role) and the role vocabulary
        1..1
    ok 4 - link uniqueness and vocabulary (database)
    # Subtest: transaction commit and rollback
        # Subtest: commits the version bump and the link together
        ok 1 - commits the version bump and the link together
        # Subtest: rolls back everything when the domain rejects the command
        ok 2 - rolls back everything when the domain rejects the command
        # Subtest: rolls back the version bump when storing the link fails inside the database
        ok 3 - rolls back the version bump when storing the link fails inside the database
        # Subtest: rolls back a failed attempt registration, leaving no attempt behind
        ok 4 - rolls back a failed attempt registration, leaving no attempt behind
        1..4
    ok 5 - transaction commit and rollback
    # Subtest: optimistic concurrency
        # Subtest: lets simultaneous writers succeed only with distinct versions or an explicit conflict, never a silent loss
        ok 1 - lets simultaneous writers succeed only with distinct versions or an explicit conflict, never a silent loss
        # Subtest: rejects, deterministically, a writer that decided on an older version
        ok 2 - rejects, deterministically, a writer that decided on an older version
        # Subtest: re-reads and re-evaluates on retry: a duplicate that lost the race becomes an idempotent no-op
        ok 3 - re-reads and re-evaluates on retry: a duplicate that lost the race becomes an idempotent no-op
        # Subtest: loses no update when writers retry on conflict
        ok 4 - loses no update when writers retry on conflict
        # Subtest: loads the case version and its links from one snapshot (no torn read)
        ok 5 - loads the case version and its links from one snapshot (no torn read)
        # Subtest: reads one snapshot for the duplicate check: expected version 2 after the racing commit is an idempotent success at version 2
        ok 6 - reads one snapshot for the duplicate check: expected version 2 after the racing commit is an idempotent success at version 2
        # Subtest: in the same race, the old expected version 1 is a concurrency conflict even though the link now exists
        ok 7 - in the same race, the old expected version 1 is a concurrency conflict even though the link now exists
        # Subtest: does not suppress an unrelated database error: a unique violation from a racing raw insert is thrown and rolled back
        ok 8 - does not suppress an unrelated database error: a unique violation from a racing raw insert is thrown and rolled back
        # Subtest: two concurrent identical link requests: exactly one is stored, the other is a stale writer and a retry is idempotent
        ok 9 - two concurrent identical link requests: exactly one is stored, the other is a stale writer and a retry is idempotent
        # Subtest: two concurrent different link requests on the same version: one wins, the stale one is rejected and succeeds after a fresh read
        ok 10 - two concurrent different link requests on the same version: one wins, the stale one is rejected and succeeds after a fresh read
        # Subtest: rejects a stale write at the database boundary: the version predicate is atomic
        ok 11 - rejects a stale write at the database boundary: the version predicate is atomic
        # Subtest: repository-shape conflict: the loser of a concurrent pair carries expectedVersion and no actualVersion
        ok 12 - repository-shape conflict: the loser of a concurrent pair carries expectedVersion and no actualVersion
        # Subtest: race at the boundary: two concurrent new links at MAX - 1, one reaches MAX and the other conflicts; the next new link is exhausted
        ok 13 - race at the boundary: two concurrent new links at MAX - 1, one reaches MAX and the other conflicts; the next new link is exhausted
        1..13
    ok 6 - optimistic concurrency
    1..6
ok 12 - Investigation links through the apps/api composition root (real PostgreSQL)
# Subtest: Investigation case through the apps/api composition root (real PostgreSQL)
    # Subtest: stores a case and reads it back through the port, with opened_at, version 1 and no links
    ok 1 - stores a case and reads it back through the port, with opened_at, version 1 and no links
    # Subtest: refuses to store a second case with an id that already exists, and keeps the first untouched
    ok 2 - refuses to store a second case with an id that already exists, and keeps the first untouched
    # Subtest: returns undefined for an unknown case
    ok 3 - returns undefined for an unknown case
    # Subtest: rolls back a failed open, leaving no case behind
    ok 4 - rolls back a failed open, leaving no case behind
    1..4
ok 13 - Investigation case through the apps/api composition root (real PostgreSQL)
# Subtest: composeInvestigation startup (real PostgreSQL, isolated database)
    # Subtest: positive control: with SDRIS_ENV=test it composes, issues a handle for an ephemeral principal and one command succeeds
    ok 1 - positive control: with SDRIS_ENV=test it composes, issues a handle for an ephemeral principal and one command succeeds
    # Subtest: actual composition: a denied call is refused before any query or connection checkout and is logged once
    ok 2 - actual composition: a denied call is refused before any query or connection checkout and is logged once
    # Subtest: actual composition: a context that stops being inspectable is refused as invalid_request_context before any query (regression)
    ok 3 - actual composition: a context that stops being inspectable is refused as invalid_request_context before any query (regression)
    # Subtest: actual composition: a securityEvents getter that changes between reads is captured once and the same sink serves both consumers (regression)
    ok 4 - actual composition: a securityEvents getter that changes between reads is captured once and the same sink serves both consumers (regression)
    # Subtest: actual composition: every option is read exactly once and the captured values are the ones wired
    ok 5 - actual composition: every option is read exactly once and the captured values are the ones wired
    # Subtest: actual composition: an asynchronously failing security sink never changes a refusal
    ok 6 - actual composition: an asynchronously failing security sink never changes a refusal
    # Subtest: negative control, same database and code, only the environment changed: NODE_ENV=production
    ok 7 - negative control, same database and code, only the environment changed: NODE_ENV=production
    # Subtest: negative control, same database and code, only the environment changed: SDRIS_ENV unset
    ok 8 - negative control, same database and code, only the environment changed: SDRIS_ENV unset
    # Subtest: negative control, same database and code, only the environment changed: SDRIS_ENV empty
    ok 9 - negative control, same database and code, only the environment changed: SDRIS_ENV empty
    # Subtest: negative control, same database and code, only the environment changed: SDRIS_ENV=prod
    ok 10 - negative control, same database and code, only the environment changed: SDRIS_ENV=prod
    # Subtest: negative control, same database and code, only the environment changed: SDRIS_ENV=Test
    ok 11 - negative control, same database and code, only the environment changed: SDRIS_ENV=Test
    # Subtest: negative control, same database and code, only the environment changed: conflicting: SDRIS_ENV=local and NODE_ENV=production
    ok 12 - negative control, same database and code, only the environment changed: conflicting: SDRIS_ENV=local and NODE_ENV=production
    # Subtest: a connection that is not a disposable local database is refused even in a matching environment
    ok 13 - a connection that is not a disposable local database is refused even in a matching environment
    1..13
ok 14 - composeInvestigation startup (real PostgreSQL, isolated database)
1..14
# tests 151
# suites 21
# pass 151
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 20320.64625

> sdris@0.0.0 test:runtime /repo
> node --test tests/runtime/*.test.mjs

TAP version 13
# Subtest: builds the required workspace packages from a clean state (dependencies first)
ok 1 - builds the required workspace packages from a clean state (dependencies first)
# Subtest: apps/api/dist ships no identity fixtures, no fixture principal ids and no credential-like literal
ok 2 - apps/api/dist ships no identity fixtures, no fixture principal ids and no credential-like literal
# Subtest: TypeScript consumers resolve declarations; the source condition resolves source
ok 3 - TypeScript consumers resolve declarations; the source condition resolves source
# Subtest: plain Node resolves package names to compiled JavaScript
ok 4 - plain Node resolves package names to compiled JavaScript
# Subtest: the compiled composition root drives PostgreSQL in a plain node process
ok 5 - the compiled composition root drives PostgreSQL in a plain node process
1..5
# tests 5
# suites 0
# pass 5
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 4165.704958
`;
