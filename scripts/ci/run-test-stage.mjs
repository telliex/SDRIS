#!/usr/bin/env node
/**
 * S0-10 D-M-F4: the outer, fail-closed boundary of one database test stage.
 *
 *   node scripts/ci/run-test-stage.mjs --deadline-ms <n> --expect-dir <dir> --expect-suffix <suffix>
 *        [--grace-ms <n>] [--confirm-ms <n>] [--drain-ms <n>] -- <runner command ... --test ... <test files or globs>>
 *
 * It starts the runner in its OWN process group (POSIX), lets the unchanged TAP output pass through, adds a second structured
 * reporter (`test-stage-reporter.mjs`), enforces a monotonic deadline and decides the outcome from BOTH the child's exit
 * status and the structured records. A process exit code alone is never proof of success: Node 22 exits 0 for a failed
 * `after` hook, and a leaked client keeps a runner alive indefinitely.
 *
 * Exit status (a stage is PASS only with 0):
 *   0    the runner exited 0, the structured evidence is complete and clean, and no descendant was left behind
 *   1    a test, hook or suite failed or was cancelled; evidence is missing, truncated, duplicated or inconsistent; the runner
 *        exited nonzero; or a descendant outlived the runner
 *   2    wrong usage or an unexpected supervisor error
 *   124  the deadline was exceeded and the owned process group was terminated and confirmed gone
 *   126  the stage itself passed but its output could NOT be delivered completely (a stalled or broken consumer)
 *   125  the deadline was exceeded and termination of the owned process group could NOT be confirmed
 *   130 / 143  the supervisor itself received SIGINT / SIGTERM; it terminated its own group first
 *
 * What it owns: only the runner's process group. It never signals another process. Killing a runner does not close PostgreSQL
 * sessions or drop a leftover test database; the fixture reports that, and the CI database cleanup verification fails on it.
 * Output: the runner's stdout and stderr are forwarded with backpressure and every byte is counted. The supervisor waits for the
 * runner's `close` event (its stdio ended), not merely `exit`, then for its own forwarded writes to be flushed, within
 * --drain-ms (default 30000). It then leaves through `process.exitCode` and the natural end of its event loop. Only when the
 * drain failed (a consumer that stopped reading, or a stream error) does it fall back to `process.exit`, report the delivery
 * failure, keep an already failing exit status, and never return 0.
 * The final diagnostic line is part of the same contract: it is written with a completion callback within a bounded finalization
 * step (min(--drain-ms, 5 s)); a destination that blocks, errors or closes first makes the delivery incomplete (exit status as
 * above, never 0). A write callback means the stream accepted the data, not that a downstream CI service has stored it.
 * Errors are observed while the runner and its file processes are alive (until their natural exit); an error raised after that
 * point is outside what any runner can see. The supervisor never force-exits a runner that is still working.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPORTER = fileURLToPath(new URL('./test-stage-reporter.mjs', import.meta.url));
const say = (message) => process.stderr.write(`[run-test-stage] ${message}\n`);
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/** True when the promise settled within `ms`, false otherwise; the timer is always cleared so that it never holds the process. */
async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout(false), Math.max(0, ms));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Forwards one runner stream to the supervisor's own stream with backpressure (`pipe` pauses the runner's pipe while the
 * destination is busy) and counts every byte. A broken destination is recorded, never ignored, and the runner's pipe keeps
 * being read, so that a dead consumer can never block the runner.
 */
export function forwardOutput(name, source, destination) {
  const tracker = { name, source, destination, bytes: 0, errors: [] };
  source.on('data', (chunk) => {
    tracker.bytes += chunk.length;
  });
  source.on('error', (error) =>
    tracker.errors.push(`reading the runner's ${name}: ${error.message}`),
  );
  destination.on('error', (error) => {
    tracker.errors.push(`writing ${name}: ${error.message}`);
    source.unpipe(destination);
    source.resume();
  });
  source.pipe(destination, { end: false });
  return tracker;
}

/** Resolves true when every write issued so far to the stream has been flushed (the write callbacks run in order). */
function flushWithin(stream, ms) {
  return new Promise((resolveFlush) => {
    const timer = setTimeout(() => resolveFlush(false), Math.max(0, ms));
    try {
      stream.write('', (error) => {
        clearTimeout(timer);
        resolveFlush(!error);
      });
    } catch {
      clearTimeout(timer);
      resolveFlush(false);
    }
  });
}

/**
 * Writes one final line to a stream and resolves true only when the stream reported that write complete. It resolves false when
 * the stream errors, closes or does not complete within `ms`. It settles exactly once: a completion that arrives after a timeout
 * can never turn the result into a late success. The callback confirms the writable stream's own completion semantics only.
 */
export function deliverFinal(stream, text, ms) {
  return new Promise((resolveDelivery) => {
    let settled = false;
    let timer;
    const finish = (delivered) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.off('close', onClose);
      resolveDelivery(delivered);
    };
    const onClose = () => finish(false);
    timer = setTimeout(() => finish(false), Math.max(0, ms));
    stream.once('close', onClose);
    try {
      stream.write(text, (error) => finish(!error));
    } catch {
      finish(false);
    }
  });
}

/** The exit status once the final diagnostic's delivery is known: a failing status is kept, a clean one never survives a loss. */
export const finalExitCode = (code, deliveryComplete) =>
  deliveryComplete || code !== 0 ? code : 126;

/**
 * The last step of a stage: delivers the final diagnostic within its own bounded budget and decides the exit status and whether the
 * process may leave through the natural end of its event loop. `natural` is true only when everything the runner wrote was
 * delivered AND the final diagnostic was acknowledged; otherwise the caller must use the bounded explicit exit.
 */
export async function conclude({ stream, text, code, drainComplete, finalMs }) {
  const delivered = await deliverFinal(stream, text, finalMs);
  return { code: finalExitCode(code, delivered), natural: drainComplete && delivered, delivered };
}

/**
 * Waits, within one bounded budget, until the runner's stdio has closed (not merely until the runner exited: its last output may
 * still be unread) and until everything forwarded has been flushed to the supervisor's own streams. `complete` is false when the
 * budget ran out or a stream failed, and `problems` says why. The runner's pipes are destroyed only after the budget expired.
 */
export async function drainOutput({ closed, trackers, drainMs }) {
  const deadline = performance.now() + drainMs;
  const left = () => deadline - performance.now();
  const problems = [];
  if (!(await within(closed, left()))) {
    problems.push(`the runner's output pipes did not close within ${drainMs} ms`);
    for (const tracker of trackers) tracker.source?.destroy();
  }
  for (const tracker of trackers) problems.push(...tracker.errors);
  for (const tracker of trackers) {
    if (!(await flushWithin(tracker.destination, left()))) {
      problems.push(`${tracker.name} did not accept the forwarded output within ${drainMs} ms`);
    }
  }
  return { complete: problems.length === 0, problems };
}

function parseArguments(argv) {
  const separator = argv.indexOf('--');
  if (separator < 0) throw new Error('missing "--" before the runner command');
  const options = new Map();
  for (let i = 0; i < separator; i += 2) {
    const key = argv[i];
    if (!key?.startsWith('--') || separator - i < 2) throw new Error(`bad option "${key}"`);
    options.set(key.slice(2), argv[i + 1]);
  }
  const number = (name, fallback) => {
    const value = options.get(name);
    if (value === undefined) {
      if (fallback === undefined) throw new Error(`--${name} is required`);
      return fallback;
    }
    if (!/^[0-9]+$/.test(value) || Number(value) <= 0)
      throw new Error(`--${name} must be a positive integer`);
    return Number(value);
  };
  const command = argv.slice(separator + 1);
  if (command.length === 0) throw new Error('missing runner command');
  const expectDir = options.get('expect-dir');
  const expectSuffix = options.get('expect-suffix');
  if (!expectDir || !expectSuffix) throw new Error('--expect-dir and --expect-suffix are required');
  return {
    deadlineMs: number('deadline-ms'),
    graceMs: number('grace-ms', 5000),
    confirmMs: number('confirm-ms', 5000),
    drainMs: number('drain-ms', 30000),
    expectDir,
    expectSuffix,
    command,
  };
}

/** The files the runner is expected to report on: every `*<suffix>` file below <dir> (node_modules excluded). */
function expectedFiles(dir, suffix) {
  const walk = (current) =>
    readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
      if (entry.isDirectory())
        return entry.name === 'node_modules' ? [] : walk(join(current, entry.name));
      return entry.name.endsWith(suffix) ? [resolve(join(current, entry.name))] : [];
    });
  return walk(resolve(dir));
}

const groupAlive = (pgid) => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

// A test-only seam: it makes every signal a no-op, so that the "termination could not be confirmed" path is reachable.
const signalGroup = (pgid, signal) => {
  if (process.env.SDRIS_TEST_STAGE_SIMULATE_KILL_FAILURE === '1') return;
  try {
    process.kill(-pgid, signal);
  } catch {
    // the group is already gone
  }
};

async function waitUntilGone(pgid, ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (!groupAlive(pgid)) return true;
    await sleep(25);
  }
  return !groupAlive(pgid);
}

/** Terminates the owned process group: SIGTERM, then SIGKILL after the grace period. Returns true when it is confirmed gone. */
async function terminateGroup(pgid, graceMs, confirmMs) {
  signalGroup(pgid, 'SIGTERM');
  if (await waitUntilGone(pgid, graceMs)) return true;
  signalGroup(pgid, 'SIGKILL');
  return waitUntilGone(pgid, confirmMs);
}

/** Validates the structured records and returns the list of problems (empty means complete and clean). */
export function validateRecords(records, expected) {
  const problems = [];
  const bad = records.filter((record) => record === null).length;
  if (bad > 0) problems.push(`${bad} unreadable structured record(s)`);
  const good = records.filter((record) => record !== null);
  const ends = good.filter((record) => record.t === 'end');
  if (ends.length !== 1)
    problems.push(
      `the structured stream has ${ends.length} terminal record(s) instead of 1 (incomplete evidence)`,
    );
  else if (good[good.length - 1].t !== 'end')
    problems.push('the terminal record is not the last record (incomplete evidence)');
  const failures = good.filter((record) => record.t === 'fail');
  if (failures.length > 0) {
    problems.push(
      `${failures.length} failed or cancelled record(s): ` +
        failures
          .slice(0, 3)
          .map(
            (f) =>
              `"${String(f.name).split('/').slice(-2).join('/')}"${f.error ? ` - ${f.error.slice(0, 80)}` : ''}`,
          )
          .join('; '),
    );
  }
  const overall = good.filter((record) => record.t === 'summary' && record.file === null);
  if (overall.length !== 1)
    problems.push(`${overall.length} overall summary record(s) instead of 1 (incomplete evidence)`);
  else {
    const { success, counts } = overall[0];
    if (!success || counts.failed > 0 || counts.cancelled > 0)
      problems.push(`the overall summary is not clean: ${JSON.stringify(counts)}`);
    if (!(counts.tests > 0)) problems.push('the overall summary reports no tests');
    const leaves = good.filter(
      (record) => (record.t === 'pass' || record.t === 'fail') && record.kind === 'test',
    ).length;
    if (leaves !== counts.tests)
      problems.push(`${leaves} test record(s) but the overall summary counts ${counts.tests}`);
    const perFile = good.filter((record) => record.t === 'summary' && record.file !== null);
    const sum = perFile.reduce((total, record) => total + record.counts.tests, 0);
    if (sum !== counts.tests)
      problems.push(
        `the per-file summaries add up to ${sum} test(s) but the overall summary counts ${counts.tests}`,
      );
  }
  const perFile = good.filter((record) => record.t === 'summary' && record.file !== null);
  const counts = new Map();
  for (const record of perFile) counts.set(record.file, (counts.get(record.file) ?? 0) + 1);
  const missing = expected.filter((file) => !counts.has(file));
  const duplicated = [...counts].filter(([, n]) => n > 1).map(([file]) => file);
  const unexpected = [...counts.keys()].filter((file) => !expected.includes(file));
  const short = (files) => files.map((file) => file.split('/').slice(-2).join('/')).join(', ');
  if (missing.length > 0)
    problems.push(`${missing.length} expected test file(s) produced no summary: ${short(missing)}`);
  if (duplicated.length > 0) problems.push(`duplicate summaries for: ${short(duplicated)}`);
  if (unexpected.length > 0)
    problems.push(`${unexpected.length} unexpected test file(s) reported: ${short(unexpected)}`);
  for (const record of perFile) {
    if (!record.success || record.counts.failed > 0 || record.counts.cancelled > 0) {
      problems.push(`file ${short([record.file])} is not clean: ${JSON.stringify(record.counts)}`);
    }
  }
  return problems;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const expected = expectedFiles(options.expectDir, options.expectSuffix);
  if (expected.length === 0)
    throw new Error(
      `no ${options.expectSuffix} file below ${options.expectDir}: nothing to supervise`,
    );

  const [executable, ...baseArguments] = options.command;
  const runnerIndex = baseArguments.indexOf('--test');
  if (runnerIndex < 0) throw new Error('the runner command must contain "--test"');
  const workDirectory = mkdtempSync(join(tmpdir(), 'sdris-test-stage-'));
  const eventsFile = join(workDirectory, 'results.ndjson');
  const runnerArguments = [...baseArguments];
  runnerArguments.splice(
    runnerIndex + 1,
    0,
    '--test-reporter=tap',
    '--test-reporter-destination=stdout',
    `--test-reporter=${REPORTER}`,
    `--test-reporter-destination=${eventsFile}`,
  );

  const started = performance.now();
  // A supervised runner is always a root runner: a NODE_TEST_CONTEXT inherited from an enclosing `node --test` would make it
  // behave as a nested child process and run nothing.
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const child = spawn(executable, runnerArguments, {
    detached: true,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const pgid = child.pid;
  const trackers = [
    forwardOutput('stdout', child.stdout, process.stdout),
    forwardOutput('stderr', child.stderr, process.stderr),
  ];
  let exit = null;
  let spawnError = null;
  const exited = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => {
      exit = { code, signal };
      resolveExit();
    });
    child.once('error', (error) => {
      spawnError = error;
      exit = { code: null, signal: null };
      resolveExit();
    });
  });
  // `close` comes after `exit`, once the runner's stdio streams have ended: only then has all its output been read.
  const closed = new Promise((resolveClosed) => {
    child.once('close', resolveClosed);
    child.once('error', resolveClosed);
  });

  let interrupted = null;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      interrupted = signal;
    });
  }

  let timedOut = false;
  while (exit === null && !timedOut && interrupted === null) {
    await within(exited, 50);
    if (performance.now() - started >= options.deadlineMs) timedOut = exit === null;
  }

  let unconfirmed = false;
  if (exit === null) {
    const why = interrupted
      ? `received ${interrupted}`
      : `exceeded its ${options.deadlineMs} ms deadline`;
    say(
      `the run ${why} after ${Math.round(performance.now() - started)} ms: terminating its own process group ${pgid} (SIGTERM, then SIGKILL after ${options.graceMs} ms)`,
    );
    unconfirmed = !(await terminateGroup(pgid, options.graceMs, options.confirmMs));
    await within(exited, options.confirmMs);
  }

  // Descendants that outlive the runner's own exit belong to the same owned group.
  let descendants = false;
  if (!timedOut && interrupted === null && spawnError === null && groupAlive(pgid)) {
    descendants = true;
    say('descendant process(es) of the runner outlived its exit; terminating them');
    if (!(await terminateGroup(pgid, 0, options.confirmMs))) unconfirmed = true;
  }

  // A process group that could not be terminated still holds the runner's pipes, so they cannot close: do not wait the full
  // drain budget for it, only the confirmation period.
  const drain = await drainOutput({
    closed,
    trackers,
    drainMs: unconfirmed ? Math.min(options.drainMs, options.confirmMs) : options.drainMs,
  });

  const problems = [];
  if (spawnError) problems.push(`the runner could not be started: ${spawnError.message}`);
  if (interrupted) problems.push(`the supervisor received ${interrupted}`);
  if (timedOut)
    problems.push(`the run exceeded its ${options.deadlineMs} ms deadline and was terminated`);
  if (unconfirmed) problems.push(`termination of process group ${pgid} could NOT be confirmed`);
  if (descendants) problems.push('descendant processes outlived the runner');
  if (!timedOut && !interrupted && exit && !spawnError && (exit.code !== 0 || exit.signal)) {
    problems.push(`the runner exited with ${exit.signal ?? `status ${exit.code}`}`);
  }
  let summaryLine = '';
  if (!timedOut && !interrupted && !spawnError) {
    let records = [];
    if (existsSync(eventsFile)) {
      records = readFileSync(eventsFile, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        });
    }
    const recordProblems = validateRecords(records, expected);
    problems.push(...recordProblems);
    if (recordProblems.length === 0) {
      const overall = records.find((record) => record.t === 'summary' && record.file === null);
      summaryLine = `${overall.counts.tests} test(s), ${expected.length} expected file(s), all accounted for`;
    }
  }
  rmSync(workDirectory, { recursive: true, force: true });

  let code = 0;
  if (timedOut) code = unconfirmed ? 125 : 124;
  else if (interrupted) code = interrupted === 'SIGINT' ? 130 : 143;
  else if (unconfirmed) code = 125;
  else if (problems.length > 0) code = 1;
  if (!drain.complete) {
    problems.push(`output delivery INCOMPLETE: ${drain.problems.join('; ')}`);
    if (code === 0) code = 126; // a stage whose evidence could not be delivered is never a pass
  }
  const forwarded = trackers.map((tracker) => `${tracker.name} ${tracker.bytes} B`).join(', ');
  // The final diagnostic is written exactly once, within its own bounded step, and its delivery decides the exit status too.
  const concluded = await conclude({
    stream: process.stderr,
    drainComplete: drain.complete,
    code,
    finalMs: Math.min(options.drainMs, 5000),
    text: `[run-test-stage] ${code === 0 ? 'ok' : 'FAIL'} after ${Math.round(performance.now() - started)} ms: ${code === 0 ? summaryLine : problems.join(' | ')}; forwarded ${forwarded} (exit ${code})\n`,
  });
  code = concluded.code;
  if (concluded.natural) {
    // Everything was read, flushed and acknowledged: leave through the exit status and the natural end of the event loop.
    process.exitCode = code;
    return;
  }
  // A destination that stopped accepting data would keep the event loop alive forever: this is the bounded, reported fallback.
  process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(async (error) => {
    await deliverFinal(
      process.stderr,
      `[run-test-stage] unexpected supervisor error: ${error.stack ?? error.message}\n`,
      1000,
    );
    process.exit(2); // nonzero whether or not the message could be delivered
  });
}
