#!/usr/bin/env node
/**
 * S0-10 D-M-F4: the outer, fail-closed boundary of one database test stage.
 *
 *   node scripts/ci/run-test-stage.mjs --deadline-ms <n> --expect-dir <dir> --expect-suffix <suffix>
 *        [--grace-ms <n>] [--confirm-ms <n>] -- <runner command ... --test ... <test files or globs>>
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
 *   125  the deadline was exceeded and termination of the owned process group could NOT be confirmed
 *   130 / 143  the supervisor itself received SIGINT / SIGTERM; it terminated its own group first
 *
 * What it owns: only the runner's process group. It never signals another process. Killing a runner does not close PostgreSQL
 * sessions or drop a leftover test database; the fixture reports that, and the CI database cleanup verification fails on it.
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
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });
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

  let interrupted = null;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      interrupted = signal;
    });
  }

  let timedOut = false;
  while (exit === null && !timedOut && interrupted === null) {
    await Promise.race([exited, sleep(50)]);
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
    await Promise.race([exited, sleep(options.confirmMs)]);
  }

  // Descendants that outlive the runner's own exit belong to the same owned group.
  let descendants = false;
  if (!timedOut && interrupted === null && spawnError === null && groupAlive(pgid)) {
    descendants = true;
    say('descendant process(es) of the runner outlived its exit; terminating them');
    if (!(await terminateGroup(pgid, 0, options.confirmMs))) unconfirmed = true;
  }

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
  say(
    `${code === 0 ? 'ok' : 'FAIL'} after ${Math.round(performance.now() - started)} ms: ${code === 0 ? summaryLine : problems.join(' | ')} (exit ${code})`,
  );
  process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    say(`unexpected supervisor error: ${error.stack ?? error.message}`);
    process.exit(2);
  });
}
