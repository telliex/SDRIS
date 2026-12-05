import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import {
  conclude,
  deliverFinal,
  drainOutput,
  finalExitCode,
  forwardOutput,
  validateRecords,
} from '../../scripts/ci/run-test-stage.mjs';

/**
 * S0-10 D-M-F4: the fail-closed test-stage supervisor (scripts/ci/run-test-stage.mjs). Every scenario is a synthetic test
 * program run by a real `node --test` under the supervisor; no database, no Docker and no privileged operation is involved.
 * A leaked client or a long query is represented by what matters to the runner: a handle that keeps its process alive.
 * A passing test needs the supervisor's own exit status and message, never merely that a stuck process was killed.
 */
const SUPERVISOR = fileURLToPath(new URL('../../scripts/ci/run-test-stage.mjs', import.meta.url));
const directories = [];
const supervisorGroups = new Set();
const temporary = () => {
  const directory = mkdtempSync(join(tmpdir(), 'sdris-stage-test-'));
  directories.push(directory);
  return directory;
};
after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  // J: no supervisor group created by these tests may still be alive once they are done
  const alive = [...supervisorGroups].filter((pgid) => {
    try {
      process.kill(-pgid, 0);
      return true;
    } catch {
      return false;
    }
  });
  for (const pgid of alive) {
    try {
      process.kill(-pgid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
  assert.deepEqual(alive, [], 'no process group created by these tests is left behind');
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
  // A supervisor that itself hangs must fail the test, never hang it: the watchdog only makes the test FAIL.
  supervisorGroups.add(child.pid);
  const watchdog = setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }, 90000);
  const [code, signal] = await new Promise((resolve) =>
    child.once('exit', (c, s) => resolve([c, s])),
  );
  clearTimeout(watchdog);
  assert.ok(
    performance.now() - started < 89000,
    'the supervisor returned by itself (not killed by the test watchdog)',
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
    assert.equal(
      run.output.split('\n').filter((line) => /^\[run-test-stage\] (ok|FAIL) after/.test(line))
        .length,
      1,
      'exactly one final diagnostic',
    );
    assert.match(
      run.message,
      /ok after \d+ ms: 2 test\(s\), 2 expected file\(s\), all accounted for; forwarded stdout \d+ B, stderr \d+ B \(exit 0\)/,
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

/** A synthetic test that prints `lines` lines of 99 bytes (as TAP diagnostics) and optionally then fails with a known assertion. */
const payloadProgram = (
  lines,
  { fail = false } = {},
) => `${HEADER}test('prints a large payload', () => {
  for (let i = 0; i < ${lines}; i += 1) console.log('PAYLOAD ' + String(i).padStart(7, '0') + ' ' + 'z'.repeat(80));
  ${fail ? "throw new Error('THE ASSERTION MESSAGE');" : ''}
});`;
/**
 * The Node test runner re-chunks the output of a test file and starts every chunk as a new `# ` line, so a long line may be split
 * (identically with and without the supervisor). Removing those inserted `\n# ` markers restores the original lines, and every
 * restored line must be complete: the index and exactly 80 `z`.
 */
const payloadOf = (text) =>
  [...text.replace(/\n# /g, '').matchAll(/PAYLOAD (\d{7}) (z+)/g)].map(
    (match) => `${match[1]} ${match[2].length}`,
  );
const expectedPayload = (lines) =>
  Array.from({ length: lines }, (_, i) => `${String(i).padStart(7, '0')} 80`);
const sha = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex');
const tapSummary = (text) =>
  text
    .split('\n')
    .filter((line) => /^# (tests|suites|pass|fail|cancelled|skipped|todo) /.test(line));

/** How the test consumes the output of a spawned process: promptly, in small delayed reads, or not at all. */
function consume(child, mode) {
  const chunks = [];
  let bytes = 0;
  child.stdout.on('data', (chunk) => {
    chunks.push(chunk);
    bytes += chunk.length;
    if (mode === 'slow') {
      child.stdout.pause();
      setTimeout(() => child.stdout.resume(), 4);
    }
  });
  if (mode === 'slow') {
    child.stdout.pause();
    setTimeout(() => child.stdout.resume(), 700);
  } else if (mode === 'blocked') {
    child.stdout.pause(); // never resumed: the consumer stopped reading
  } else if (mode === 'closed') {
    child.stdout.destroy(); // the consumer closed its end of the pipe: the supervisor's writes fail
  }
  return { text: () => Buffer.concat(chunks).toString('utf8'), bytes: () => bytes };
}

/** Like `stage`, but the test controls how fast the supervisor's stdout is consumed. */
async function streamingStage(
  files,
  {
    consumer = 'fast',
    stderrConsumer = 'fast',
    deadlineMs = 30000,
    drainMs,
    graceMs = 800,
    confirmMs = 800,
    runner,
    env = {},
  } = {},
) {
  const directory = temporary();
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  const command = runner ?? [
    process.execPath,
    '--test',
    ...Object.keys(files).map((name) => join(directory, name)),
  ];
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
      ...(drainMs ? ['--drain-ms', String(drainMs)] : []),
      '--expect-dir',
      directory,
      '--expect-suffix',
      '.test.mjs',
      '--',
      ...command.map((part) => part.replace('<dir>', directory)),
    ],
    { env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  supervisorGroups.add(child.pid);
  const out = consume(child, consumer);
  let stderr = '';
  if (stderrConsumer === 'fast') child.stderr.on('data', (chunk) => (stderr += chunk));
  else if (stderrConsumer === 'blocked')
    child.stderr.pause(); // never read
  else if (stderrConsumer === 'closed') child.stderr.destroy(); // the consumer closed its end
  const started = performance.now();
  // A supervisor that itself hangs must fail the test, never hang it: the watchdog only makes the test FAIL.
  const watchdog = setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }, 90000);
  // `close`, not `exit`: only then has the test read everything the supervisor wrote
  const [code] = await new Promise((resolve) => child.once('close', (c, sig) => resolve([c, sig])));
  clearTimeout(watchdog);
  assert.ok(
    performance.now() - started < 89000,
    'the supervisor returned by itself (not killed by the test watchdog)',
  );
  const message = stderr
    .split('\n')
    .filter((line) => line.startsWith('[run-test-stage]'))
    .join('\n');
  const forwardedStdout = Number(/forwarded stdout (\d+) B/.exec(message)?.[1] ?? NaN);
  let leftover = false;
  try {
    process.kill(-child.pid, 0);
    leftover = true;
    process.kill(-child.pid, 'SIGKILL'); // the test's own cleanup, reported below
  } catch {
    // already gone
  }
  assert.equal(leftover, false, "the supervisor's own process group is empty once it has returned");
  return {
    code,
    out,
    stderr,
    message,
    forwardedStdout,
    elapsedMs: performance.now() - started,
    directory,
  };
}

describe('test stage supervisor: lossless output forwarding', { concurrency: 2 }, () => {
  const LINES = 60000; // about 6 MB
  test('a large successful output is preserved exactly and counted', async () => {
    const run = await streamingStage({ 'a.test.mjs': payloadProgram(LINES) });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      payloadOf(run.out.text()),
      expectedPayload(LINES),
      'every payload line arrived, complete, in order',
    );
    assert.equal(
      run.out.bytes(),
      run.forwardedStdout,
      'the consumer received exactly the bytes the supervisor reports forwarding',
    );
    assert.match(run.out.text(), /^# pass 1$/m);
    assert.match(run.message, /ok after .*forwarded stdout \d+ B/);
  });

  test('a large failing output keeps the assertion, the stack, the TAP summary and the supervisor line', async () => {
    const run = await streamingStage({ 'a.test.mjs': payloadProgram(25000, { fail: true }) });
    assert.notEqual(run.code, 0, run.stderr);
    const text = run.out.text();
    assert.deepEqual(payloadOf(text), expectedPayload(25000), 'no payload line was truncated');
    assert.match(text, /THE ASSERTION MESSAGE/);
    assert.match(text, /^\s+stack: \|-$/m, 'the stack trace is present in the TAP failure record');
    assert.match(text, /a\.test\.mjs:\d+:\d+/, 'and points into the failing test file');
    assert.match(text, /^# fail 1$/m, 'the TAP failure summary is complete');
    assert.equal(run.out.bytes(), run.forwardedStdout);
    assert.match(run.message, /FAIL after .*failed or cancelled record.*; forwarded stdout \d+ B/);
  });

  test('a slow consumer receives the same output as an unsupervised runner, plus the supervisor line', async () => {
    const directory = temporary();
    writeFileSync(join(directory, 'a.test.mjs'), payloadProgram(25000, { fail: true }));
    const environment = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    const plain = spawn(
      process.execPath,
      ['--test', '--test-reporter=tap', join(directory, 'a.test.mjs')],
      {
        env: environment,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const plainOut = consume(plain, 'slow');
    plain.stderr.resume();
    await new Promise((resolve) => plain.once('close', resolve));
    const run = await streamingStage(
      { 'a.test.mjs': payloadProgram(25000, { fail: true }) },
      { consumer: 'slow' },
    );
    assert.notEqual(run.code, 0);
    assert.equal(
      sha(payloadOf(run.out.text())),
      sha(payloadOf(plainOut.text())),
      'the payload is identical',
    );
    assert.deepEqual(
      tapSummary(run.out.text()).filter((line) => !/^# duration/.test(line)),
      tapSummary(plainOut.text()).filter((line) => !/^# duration/.test(line)),
    );
    assert.equal(run.out.bytes(), run.forwardedStdout);
    assert.match(run.message, /FAIL after/, 'the additional supervisor diagnostic is present');
  });

  test('a runner that exits right after writing a large output to a slow consumer loses not one byte', async () => {
    const writer = `const text = Array.from({ length: 30000 }, (_, i) => 'PAYLOAD ' + String(i).padStart(7, '0') + ' ' + 'z'.repeat(80)).join('\\n') + '\\n';
      process.stdout.write(text, () => process.exit(0));`;
    const run = await streamingStage(
      { 'a.test.mjs': 'export {};', 'writer.mjs': writer },
      { consumer: 'slow', runner: [process.execPath, '<dir>/writer.mjs', '--test'] },
    );
    const lines = run.out
      .text()
      .split('\n')
      .filter((line) => line.length > 0);
    assert.equal(lines.length, 30000, 'every line written before the exit was delivered');
    assert.ok(
      lines.every((line, i) => line === `PAYLOAD ${String(i).padStart(7, '0')} ${'z'.repeat(80)}`),
      'exactly, in order',
    );
    assert.equal(run.out.bytes(), run.forwardedStdout);
    assert.notEqual(run.code, 0, 'the missing structured evidence still fails the stage');
  });

  test('a consumer that stops reading cannot hang the supervisor: a nonzero, bounded, reported outcome', async () => {
    const run = await streamingStage(
      { 'a.test.mjs': payloadProgram(LINES) },
      { consumer: 'blocked', deadlineMs: 3000, drainMs: 1500 },
    );
    assert.ok(
      [124, 126].includes(run.code),
      `never a pass (got ${run.code}):\n${run.stderr.slice(-600)}`,
    );
    assert.ok(run.elapsedMs < 20000, `bounded (${Math.round(run.elapsedMs)} ms)`);
    assert.match(run.message, /output delivery INCOMPLETE/);
    assert.match(run.message, /FAIL/);
  });

  test('a consumer that closed its end makes an otherwise clean stage exit 126, never 0', async () => {
    const run = await streamingStage(
      { 'a.test.mjs': payloadProgram(2000) },
      { consumer: 'closed', drainMs: 3000 },
    );
    assert.equal(run.code, 126, run.stderr);
    assert.match(run.message, /output delivery INCOMPLETE/);
    assert.match(run.message, /writing stdout: .*(EPIPE|closed)/i);
  });

  test('a runner blocked by an unread consumer keeps its timeout status 124 and reports the incomplete delivery', async () => {
    const endless = `${HEADER}test('prints forever', () => { setInterval(() => console.log('PAYLOAD ' + 'z'.repeat(80)), 1); });`;
    const run = await streamingStage(
      { 'a.test.mjs': endless },
      { consumer: 'blocked', deadlineMs: 2500, drainMs: 1500 },
    );
    assert.equal(run.code, 124, run.stderr);
    assert.match(run.message, /exceeded its 2500 ms deadline/);
    assert.match(run.message, /output delivery INCOMPLETE/);
  });
});

describe('test stage supervisor: bounded delivery of the final diagnostic', () => {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const writable = (write) => new Writable({ highWaterMark: 1, write });

  test('the exit status keeps a failing status and never lets a lost diagnostic leave a clean one', () => {
    assert.equal(finalExitCode(0, true), 0);
    assert.equal(finalExitCode(0, false), 126, 'an otherwise clean stage is not a pass');
    assert.equal(finalExitCode(1, false), 1);
    assert.equal(finalExitCode(124, false), 124);
    assert.equal(finalExitCode(125, false), 125);
    assert.equal(finalExitCode(126, false), 126);
  });

  test(
    'a diagnostic that the stream completes is delivered once, and leaves no listener behind',
    { timeout: 20_000 },
    async () => {
      const received = [];
      const stream = writable((chunk, _encoding, callback) => {
        received.push(chunk.toString());
        callback();
      });
      assert.equal(await deliverFinal(stream, 'final line\n', 1000), true);
      assert.deepEqual(received, ['final line\n']);
      assert.equal(stream.listenerCount('close'), 0, 'no close listener leaks');
    },
  );

  test(
    'a stream that never completes the write is a bounded failure',
    { timeout: 20_000 },
    async () => {
      const stream = writable(() => undefined);
      const started = performance.now();
      assert.equal(await deliverFinal(stream, 'final line\n', 200), false);
      assert.ok(performance.now() - started < 3000, 'bounded');
      assert.equal(stream.listenerCount('close'), 0);
    },
  );

  test(
    'a completion that arrives after the timeout can never become a late success',
    { timeout: 20_000 },
    async () => {
      let complete;
      const stream = writable((_chunk, _encoding, callback) => (complete = callback));
      const result = await deliverFinal(stream, 'final line\n', 100);
      assert.equal(result, false);
      complete(); // the destination finally accepts the data
      await delay(100);
      assert.equal(result, false, 'the verdict does not change');
    },
  );

  test(
    'a write error, a close before completion and a throwing write are failures',
    { timeout: 20_000 },
    async () => {
      const failing = writable((_chunk, _encoding, callback) =>
        callback(new Error('EPIPE simulated')),
      );
      failing.on('error', () => undefined); // the supervisor records stream errors elsewhere
      assert.equal(await deliverFinal(failing, 'x\n', 1000), false);
      const closing = writable(function () {
        this.destroy();
      });
      assert.equal(await deliverFinal(closing, 'x\n', 1000), false);
      const throwing = {
        write() {
          throw new Error('write threw');
        },
        once() {},
        off() {},
      };
      assert.equal(await deliverFinal(throwing, 'x\n', 1000), false);
    },
  );

  test('a close without any write completion is a prompt failure, not a wait for the timeout', async () => {
    const stream = new EventEmitter();
    stream.write = () => true; // accepted, never completed
    setTimeout(() => stream.emit('close'), 50);
    const started = performance.now();
    assert.equal(await deliverFinal(stream, 'x\n', 10000), false);
    assert.ok(performance.now() - started < 3000, 'the close ended the wait');
    assert.equal(stream.listenerCount('close'), 0);
  });

  test('the conclusion: everything delivered exits naturally with the unchanged status', async () => {
    const stream = writable((_chunk, _encoding, callback) => callback());
    const result = await conclude({
      stream,
      text: 'final\n',
      code: 1,
      drainComplete: true,
      finalMs: 1000,
    });
    assert.deepEqual(result, { code: 1, natural: true, delivered: true });
  });

  test('the conclusion after a complete drain but a lost final diagnostic is never a clean exit', async () => {
    const lost = () =>
      writable((_chunk, _encoding, callback) => callback(new Error('EPIPE simulated'))).on(
        'error',
        () => undefined,
      );
    for (const [code, expected] of [
      [0, 126],
      [1, 1],
      [124, 124],
      [125, 125],
    ]) {
      const result = await conclude({
        stream: lost(),
        text: 'final\n',
        code,
        drainComplete: true,
        finalMs: 1000,
      });
      assert.equal(result.code, expected, `status ${code} with a lost diagnostic`);
      assert.equal(result.natural, false, 'the bounded explicit exit is used, not the natural one');
      assert.equal(result.delivered, false);
    }
  });

  test('the conclusion with a blocked final write is bounded, nonzero and not natural', async () => {
    const started = performance.now();
    const result = await conclude({
      stream: writable(() => undefined),
      text: 'final\n',
      code: 0,
      drainComplete: true,
      finalMs: 200,
    });
    assert.equal(result.code, 126);
    assert.equal(result.natural, false);
    assert.ok(performance.now() - started < 3000, 'bounded');
  });

  test('the conclusion never exits naturally after an incomplete drain, even if the diagnostic is delivered', async () => {
    const stream = writable((_chunk, _encoding, callback) => callback());
    const result = await conclude({
      stream,
      text: 'final\n',
      code: 126,
      drainComplete: false,
      finalMs: 1000,
    });
    assert.deepEqual(result, { code: 126, natural: false, delivered: true });
  });

  test('a closed stderr never turns a clean stage into exit 0', async () => {
    const run = await streamingStage(
      { 'a.test.mjs': PROGRAMS.clean },
      { stderrConsumer: 'closed', drainMs: 1500 },
    );
    assert.equal(run.code, 126, 'the stage was clean but its diagnostic was lost');
    assert.match(run.out.text(), /^# pass 1$/m, 'the TAP stream on stdout was still delivered');
  });

  test('a closed stderr keeps the original failure status of a failing stage', async () => {
    const run = await streamingStage(
      { 'a.test.mjs': PROGRAMS.assertion },
      { stderrConsumer: 'closed', drainMs: 1500 },
    );
    assert.equal(run.code, 1);
  });

  test('a closed stderr keeps the timeout status 124', async () => {
    const run = await streamingStage(
      { 'a.test.mjs': PROGRAMS.hang },
      { stderrConsumer: 'closed', deadlineMs: 1500, drainMs: 1500 },
    );
    assert.equal(run.code, 124);
  });

  test('a closed stderr keeps the unconfirmed-termination status 125, boundedly', async () => {
    const hangWithPid = `${HEADER}import { writeFileSync } from 'node:fs';
      import { dirname, join } from 'node:path';
      import { fileURLToPath } from 'node:url';
      test('hang', () => {
        writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'runner.pid'), String(process.ppid));
        setInterval(() => undefined, 1000);
      });`;
    const run = await streamingStage(
      { 'a.test.mjs': hangWithPid },
      {
        stderrConsumer: 'closed',
        deadlineMs: 1500,
        graceMs: 600,
        confirmMs: 600,
        drainMs: 1500,
        env: { SDRIS_TEST_STAGE_SIMULATE_KILL_FAILURE: '1' },
      },
    );
    const runnerGroup = Number(readFileSync(join(run.directory, 'runner.pid'), 'utf8'));
    try {
      assert.equal(run.code, 125);
      assert.ok(run.elapsedMs < 15000, `bounded (${Math.round(run.elapsedMs)} ms)`);
      assert.equal(
        groupAlive(runnerGroup),
        true,
        'the simulated failure really left the runner group alive',
      );
    } finally {
      try {
        process.kill(-runnerGroup, 'SIGKILL'); // the test's own cleanup of the group it created
      } catch {
        // already gone
      }
    }
    for (let i = 0; i < 100 && groupAlive(runnerGroup); i += 1)
      await new Promise((r) => setTimeout(r, 25));
    assert.equal(groupAlive(runnerGroup), false, 'nothing is left behind');
  });

  test('a stderr that nobody reads, with a runner that fills it, ends boundedly and nonzero', async () => {
    const noisy = `${HEADER}test('fills stderr', () => { setInterval(() => console.error('E'.repeat(8000)), 1); });`;
    const run = await streamingStage(
      { 'a.test.mjs': noisy },
      { stderrConsumer: 'blocked', deadlineMs: 2500, drainMs: 800 },
    );
    assert.notEqual(run.code, 0);
    assert.ok(run.elapsedMs < 30000, `bounded (${Math.round(run.elapsedMs)} ms)`);
  });
});

describe('test stage supervisor: exit versus close and bounded draining', () => {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const sink = () => {
    const received = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        received.push(chunk);
        callback();
      },
    });
    return { stream, text: () => Buffer.concat(received).toString('utf8') };
  };

  test('waits for the stdio close after the runner exited, and delivers the late output', async () => {
    const source = new PassThrough();
    const target = sink();
    const tracker = forwardOutput('stdout', source, target.stream);
    let close;
    const closed = new Promise((resolve) => (close = resolve));
    source.write('before the exit\n');
    let finished = false;
    const draining = drainOutput({ closed, trackers: [tracker], drainMs: 5000 }).then((result) => {
      finished = true;
      return result;
    });
    await delay(150);
    assert.equal(finished, false, 'the drain does not finish merely because the runner exited');
    source.write('late output after the exit\n');
    source.end();
    close();
    const result = await draining;
    assert.equal(result.complete, true, result.problems.join('; '));
    assert.equal(target.text(), 'before the exit\nlate output after the exit\n');
    assert.equal(tracker.bytes, Buffer.byteLength(target.text()));
  });

  test('a close that never comes is a reported, bounded failure, not a hang', async () => {
    const source = new PassThrough();
    const tracker = forwardOutput('stderr', source, sink().stream);
    const started = performance.now();
    const result = await drainOutput({
      closed: new Promise(() => undefined),
      trackers: [tracker],
      drainMs: 300,
    });
    assert.equal(result.complete, false);
    assert.match(result.problems.join('|'), /did not close within 300 ms/);
    assert.ok(performance.now() - started < 3000, 'bounded');
    assert.equal(
      source.destroyed,
      true,
      'the runner pipe was released only after the budget expired',
    );
  });

  test('a destination that never flushes is a reported, bounded failure', async () => {
    const source = new PassThrough();
    const stuck = new Writable({ highWaterMark: 1, write() {} });
    const tracker = forwardOutput('stdout', source, stuck);
    source.write('data that the consumer will not take\n');
    source.end();
    const started = performance.now();
    const result = await drainOutput({
      closed: Promise.resolve(),
      trackers: [tracker],
      drainMs: 300,
    });
    assert.equal(result.complete, false);
    assert.match(
      result.problems.join('|'),
      /stdout did not accept the forwarded output within 300 ms/,
    );
    assert.ok(performance.now() - started < 3000, 'bounded');
  });

  test('a failing destination is recorded, never swallowed, and the runner pipe keeps being read', async () => {
    const source = new PassThrough();
    const broken = new Writable({
      write(_chunk, _encoding, callback) {
        callback(new Error('EPIPE simulated'));
      },
    });
    const tracker = forwardOutput('stdout', source, broken);
    source.write('first\n');
    await delay(50);
    source.write('second\n');
    source.end();
    const result = await drainOutput({
      closed: Promise.resolve(),
      trackers: [tracker],
      drainMs: 1000,
    });
    assert.equal(result.complete, false);
    assert.match(result.problems.join('|'), /EPIPE simulated/);
    assert.equal(
      source.readableFlowing,
      true,
      'the source is still being consumed, so the runner cannot block',
    );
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
