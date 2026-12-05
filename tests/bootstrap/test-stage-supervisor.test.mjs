import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateRecords } from '../../scripts/ci/run-test-stage.mjs';

/**
 * S0-10 D-M-F4: the fail-closed test-stage supervisor (scripts/ci/run-test-stage.mjs). Every scenario is a synthetic test
 * program run by a real `node --test` under the supervisor; no database, no Docker and no privileged operation is involved.
 * A leaked client or a long query is represented by what matters to the runner: a handle that keeps its process alive.
 * A passing test needs the supervisor's own exit status and message, never merely that a stuck process was killed.
 */
const SUPERVISOR = fileURLToPath(new URL('../../scripts/ci/run-test-stage.mjs', import.meta.url));
const directories = [];
const temporary = () => {
  const directory = mkdtempSync(join(tmpdir(), 'sdris-stage-test-'));
  directories.push(directory);
  return directory;
};
after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

const HEADER = "import { describe, it, test, after } from 'node:test';\n";
const PROGRAMS = {
  clean: `${HEADER}test('passes', () => {});`,
  assertion: `${HEADER}test('fails an assertion', () => { throw new Error('ASSERTION FAILURE'); });`,
  afterHook: `${HEADER}describe('suite', () => { it('passes', () => {}); after(() => { throw new Error('HOOK FAILURE'); }); });`,
  // a failed teardown hook next to a handle that nobody releases: the runner stays alive
  leakedCheckout: `${HEADER}import net from 'node:net';
    describe('leaked checkout', () => {
      it('leaks', () => { net.createServer().listen(0, '127.0.0.1'); });
      after(() => { throw new Error('client still held by its owner'); });
    });`,
  // a long-running operation that its owner never finishes within the deadline
  longQuery: `${HEADER}describe('long query', () => {
    it('starts it', () => { setTimeout(() => undefined, 600000); });
    after(() => { throw new Error('operation still running'); });
  });`,
  errorDuringLifecycle: `${HEADER}describe('suite', () => {
    it('first', () => { setTimeout(() => { throw new Error('ERROR DURING LIFECYCLE'); }, 100); });
    it('second', async () => { await new Promise((r) => setTimeout(r, 700)); });
  });`,
  lateError: `${HEADER}test('passes, an error arrives after it', () => { setTimeout(() => { throw new Error('LATE ERROR'); }, 250); });`,
  hang: `${HEADER}test('passes but the event loop never empties', () => { setInterval(() => undefined, 1000); });`,
  ignoresSigterm: `${HEADER}test('ignores SIGTERM', () => { process.on('SIGTERM', () => undefined); setInterval(() => undefined, 1000); });`,
};

/** Runs the supervisor over synthetic programs. `files` maps names to program text; `only` limits what the runner is told to run. */
async function stage(
  files,
  { only, deadlineMs = 20000, graceMs = 800, confirmMs = 800, env = {} } = {},
) {
  const directory = temporary();
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  const toRun = (only ?? Object.keys(files)).map((name) => join(directory, name));
  const child = spawn(
    process.execPath,
    [
      SUPERVISOR,
      '--deadline-ms',
      String(deadlineMs),
      '--grace-ms',
      String(graceMs),
      '--confirm-ms',
      String(confirmMs),
      '--expect-dir',
      directory,
      '--expect-suffix',
      '.test.mjs',
      '--',
      process.execPath,
      '--test',
      ...toRun,
    ],
    { env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const started = performance.now();
  const [code, signal] = await new Promise((resolve) =>
    child.once('exit', (c, s) => resolve([c, s])),
  );
  const message = output
    .split('\n')
    .filter((line) => line.startsWith('[run-test-stage]'))
    .join('\n');
  const pgid = Number(/process group (\d+)/.exec(message)?.[1] ?? NaN);
  return { code, signal, output, message, pgid, elapsedMs: performance.now() - started, directory };
}

const groupAlive = (pgid) => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};
/** The supervisor named its owned group, and that group no longer exists. */
const assertGroupGone = (run) => {
  assert.ok(
    Number.isInteger(run.pgid) && run.pgid > 1,
    `the supervisor reported the group it terminated:\n${run.message}`,
  );
  assert.equal(groupAlive(run.pgid), false, 'the owned process group is gone');
};
const processAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('test stage supervisor: outcomes of real runs', { concurrency: 4 }, () => {
  test('a clean suite exits 0, keeps the TAP stream and accounts for every file', async () => {
    const run = await stage({ 'a.test.mjs': PROGRAMS.clean, 'b.test.mjs': PROGRAMS.clean });
    assert.equal(run.code, 0, run.output);
    assert.match(
      run.message,
      /ok after \d+ ms: 2 test\(s\), 2 expected file\(s\), all accounted for \(exit 0\)/,
    );
    assert.match(run.output, /^TAP version 13$/m, 'the original TAP stream is preserved');
    assert.match(run.output, /^# tests 2$/m);
    assert.match(run.output, /^# pass 2$/m);
  });

  test('an ordinary assertion failure exits nonzero', async () => {
    const run = await stage({ 'a.test.mjs': PROGRAMS.assertion });
    assert.notEqual(run.code, 0);
    assert.match(run.message, /failed or cancelled record/);
    assert.match(run.message, /ASSERTION FAILURE/);
  });

  test('a failed after hook exits nonzero although the runner itself exits 0', async () => {
    const run = await stage({ 'a.test.mjs': PROGRAMS.afterHook });
    assert.match(run.output, /^# fail 0$/m, 'precondition: the runner reports no failure');
    assert.equal(run.code, 1, run.output);
    assert.match(run.message, /HOOK FAILURE/);
  });

  test('a leaked checkout with a failed teardown hook times out with exit 124', async () => {
    const run = await stage({ 'a.test.mjs': PROGRAMS.leakedCheckout }, { deadlineMs: 2000 });
    assert.equal(run.code, 124, run.output);
    assert.match(run.message, /exceeded its 2000 ms deadline and was terminated/);
    assertGroupGone(run);
  });

  test('a long-running operation that outlives the deadline times out with exit 124', async () => {
    const run = await stage({ 'a.test.mjs': PROGRAMS.longQuery }, { deadlineMs: 2000 });
    assert.equal(run.code, 124, run.output);
    assertGroupGone(run);
  });

  test('an error during the test lifecycle is preserved as a failure', async () => {
    const run = await stage({ 'a.test.mjs': PROGRAMS.errorDuringLifecycle });
    assert.notEqual(run.code, 0, run.output);
    assert.match(run.message, /failed or cancelled record/);
  });

  test('an asynchronous error that arrives before the runner exits naturally is preserved', async () => {
    const run = await stage({ 'a.test.mjs': PROGRAMS.lateError });
    assert.notEqual(run.code, 0, run.output);
    assert.match(run.message, /failed or cancelled record/);
  });

  test('a real hang is terminated within its bound', async () => {
    const run = await stage({ 'a.test.mjs': PROGRAMS.hang }, { deadlineMs: 1500 });
    assert.equal(run.code, 124, run.output);
    assert.ok(run.elapsedMs < 8000, `bounded (${Math.round(run.elapsedMs)} ms)`);
    assertGroupGone(run);
  });

  test('a child that ignores SIGTERM is escalated to SIGKILL and confirmed gone', async () => {
    const run = await stage(
      { 'a.test.mjs': PROGRAMS.ignoresSigterm },
      { deadlineMs: 1500, graceMs: 800 },
    );
    assert.equal(run.code, 124, run.output);
    assertGroupGone(run); // SIGKILL ended what SIGTERM could not
  });

  test('termination that cannot be confirmed exits 125, boundedly', async () => {
    const run = await stage(
      { 'a.test.mjs': PROGRAMS.hang },
      {
        deadlineMs: 1500,
        graceMs: 600,
        confirmMs: 600,
        env: { SDRIS_TEST_STAGE_SIMULATE_KILL_FAILURE: '1' },
      },
    );
    try {
      assert.equal(run.code, 125, run.output);
      assert.match(run.message, /could NOT be confirmed/);
      assert.ok(run.elapsedMs < 10000, `bounded (${Math.round(run.elapsedMs)} ms)`);
      assert.equal(groupAlive(run.pgid), true, 'the simulated failure really left the group alive');
    } finally {
      if (Number.isInteger(run.pgid)) {
        try {
          process.kill(-run.pgid, 'SIGKILL'); // the test's own cleanup of the group it created
        } catch {
          // already gone
        }
      }
    }
  });

  test('an unrelated process is never touched by a timeout and its termination', async () => {
    const bystander = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      const run = await stage({ 'a.test.mjs': PROGRAMS.hang }, { deadlineMs: 1500 });
      assert.equal(run.code, 124);
      assert.equal(processAlive(bystander.pid), true, 'the unrelated process is still running');
    } finally {
      try {
        process.kill(-bystander.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  });

  test('a descendant that outlives the runner is detected, terminated and reported', async () => {
    const directory = temporary();
    const pidFile = join(directory, 'descendant.pid');
    const program = `${HEADER}import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
      test('passes and leaves a descendant', () => {
        const child = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { stdio: 'ignore' });
        child.unref();
        writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
      });`;
    const run = await stage({ 'a.test.mjs': program });
    assert.equal(run.code, 1, run.output);
    assert.match(run.message, /descendant processes outlived the runner/);
    assert.ok(existsSync(pidFile));
    const pid = Number(readFileSync(pidFile, 'utf8'));
    for (let i = 0; i < 100 && processAlive(pid); i += 1)
      await new Promise((r) => setTimeout(r, 25));
    assert.equal(processAlive(pid), false, 'the descendant was terminated');
  });

  test('a file that was expected but never ran is incomplete evidence', async () => {
    const files = {
      'a.test.mjs': PROGRAMS.clean,
      'b.test.mjs': PROGRAMS.clean,
      'c.test.mjs': PROGRAMS.clean,
    };
    const run = await stage(files, { only: ['a.test.mjs', 'b.test.mjs'] });
    assert.equal(run.code, 1, run.output);
    assert.match(run.message, /1 expected test file\(s\) produced no summary: .*c\.test\.mjs/);
  });

  test('a runner that cannot be started fails instead of passing', async () => {
    const directory = temporary();
    writeFileSync(join(directory, 'a.test.mjs'), PROGRAMS.clean);
    const child = spawn(
      process.execPath,
      [
        SUPERVISOR,
        '--deadline-ms',
        '5000',
        '--expect-dir',
        directory,
        '--expect-suffix',
        '.test.mjs',
        '--',
        '/nonexistent/runner',
        '--test',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let output = '';
    child.stderr.on('data', (chunk) => (output += chunk));
    const [code] = await new Promise((resolve) => child.once('exit', (c) => resolve([c])));
    assert.notEqual(code, 0, output);
  });

  test('wrong usage is a nonzero supervisor error, never a pass', async () => {
    const child = spawn(process.execPath, [SUPERVISOR, '--deadline-ms', '1000'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stderr.on('data', (chunk) => (output += chunk));
    const [code] = await new Promise((resolve) => child.once('exit', (c) => resolve([c])));
    assert.equal(code, 2, output);
  });
});

describe('test stage supervisor: validation of the structured records', () => {
  const file = '/work/src/a.integration.test.ts';
  const clean = [
    { t: 'pass', name: 'works', nesting: 1, file, kind: 'test', skip: false, todo: false },
    { t: 'pass', name: 'suite', nesting: 0, file, kind: 'suite', skip: false, todo: false },
    { t: 'summary', file, success: true, counts: { tests: 1, failed: 0, cancelled: 0, passed: 1 } },
    {
      t: 'summary',
      file: null,
      success: true,
      counts: { tests: 1, failed: 0, cancelled: 0, passed: 1 },
    },
    { t: 'end' },
  ];
  const problems = (records, expected = [file]) => validateRecords(records, expected);

  test('complete, clean evidence has no problem', () => {
    assert.deepEqual(problems(clean), []);
  });

  test('a missing terminal marker is incomplete evidence', () => {
    assert.match(problems(clean.slice(0, -1)).join('|'), /0 terminal record\(s\) instead of 1/);
  });

  test('a repeated or non-final terminal marker is incomplete evidence', () => {
    assert.match(problems([...clean, { t: 'end' }]).join('|'), /2 terminal record\(s\)/);
    const moved = [
      ...clean.slice(0, -1),
      { t: 'pass', name: 'late', nesting: 1, file, kind: 'test' },
      { t: 'end' },
    ];
    assert.ok(problems([{ t: 'end' }, ...clean.slice(0, -1), { t: 'end' }]).length > 0);
    assert.ok(problems(moved).length > 0);
  });

  test('an unreadable record is never a pass', () => {
    assert.match(
      problems([...clean.slice(0, -1), null, clean.at(-1)]).join('|'),
      /unreadable structured record/,
    );
  });

  test('a failed or cancelled record fails even when the summaries look clean', () => {
    const records = [
      { t: 'fail', name: 'suite', nesting: 0, file, kind: 'suite', error: 'HOOK FAILURE' },
      ...clean,
    ];
    assert.match(problems(records).join('|'), /1 failed or cancelled record\(s\).*HOOK FAILURE/);
  });

  test('a missing overall summary is incomplete evidence', () => {
    const records = clean.filter((record) => !(record.t === 'summary' && record.file === null));
    assert.match(problems(records).join('|'), /0 overall summary record\(s\) instead of 1/);
  });

  test('a summary that reports no tests, or failures, or cancellations, is not clean', () => {
    const none = clean.map((r) =>
      r.t === 'summary' && r.file === null ? { ...r, counts: { ...r.counts, tests: 0 } } : r,
    );
    assert.match(problems(none).join('|'), /reports no tests/);
    const cancelled = clean.map((r) =>
      r.t === 'summary' && r.file === null ? { ...r, counts: { ...r.counts, cancelled: 1 } } : r,
    );
    assert.match(problems(cancelled).join('|'), /overall summary is not clean/);
  });

  test('records and summaries that disagree are inconsistent', () => {
    const extra = [{ t: 'pass', name: 'extra', nesting: 1, file, kind: 'test' }, ...clean];
    assert.match(problems(extra).join('|'), /2 test record\(s\) but the overall summary counts 1/);
    const perFile = clean.map((r) =>
      r.t === 'summary' && r.file === file ? { ...r, counts: { ...r.counts, tests: 2 } } : r,
    );
    assert.match(problems(perFile).join('|'), /per-file summaries add up to 2/);
  });

  test('missing, duplicate and unexpected file results are rejected', () => {
    assert.match(
      problems(clean, [file, '/work/src/b.integration.test.ts']).join('|'),
      /1 expected test file\(s\) produced no summary: .*b\.integration/,
    );
    assert.match(problems(clean, []).join('|'), /1 unexpected test file\(s\) reported/);
    const dup = [...clean.slice(0, 3), clean[2], ...clean.slice(3)];
    assert.match(problems(dup).join('|'), /duplicate summaries for/);
  });
});
