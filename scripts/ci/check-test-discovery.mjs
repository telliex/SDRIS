#!/usr/bin/env node
/**
 * S0-10 Package B: the machine-checkable test discovery contract (specification docs/specs/S0-10-ci-quality-gates.md,
 * section 7). It reads the captured output of `pnpm db:test` (four Node TAP streams) and decides whether the tests that
 * must have run did run, and whether anything was skipped, left TODO or failed that the contract does not permit.
 *
 *   node scripts/ci/check-test-discovery.mjs <log-file> [--inventory <file>]
 *
 * Exit code 0: the contract holds. 1: at least one violation (an unreadable, empty or truncated log is a violation).
 * 2: wrong usage. The parser builds a tree from the TAP structure (indentation and `# Subtest:` headers). It never
 * infers that a child ran from its parent's `ok`, and it never relies on aggregate counts to show that a test ran.
 * Test names are not changed to suit this file: when a name changes, the constants below change with it.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// ---- the contract (specification 7.2) ---------------------------------------------------------------------------------

export const EXPECTED_STREAMS = 4;

/** The S0-08 catalogue: exactly 46 scenario ids (cross-checked with `buildScenarios()` when this file was written). */
export const SCENARIO_IDS = [
  'RU-01',
  'RU-02',
  'RU-03',
  'RU-04',
  'RU-05',
  'RU-06',
  'RU-07',
  'GU-01',
  'GU-02',
  'GU-03',
  'GU-04',
  'GA-01',
  'GA-02',
  'GC-01',
  'GC-02',
  'GC-03',
  'RA-01',
  'RA-02',
  'RA-03',
  'RA-04',
  'RA-05',
  'RA-06',
  'RA-07',
  'RA-08',
  'OC-01',
  'OC-02',
  'OC-03',
  'OC-04',
  'LA-01',
  'LA-02',
  'LA-03',
  'LA-04',
  'LA-05',
  'LA-06',
  'LA-07a',
  'LA-07b',
  'LA-07c',
  'LA-07d',
  'LA-07e',
  'LA-08',
  'LA-09',
  'LA-10',
  'LA-11',
  'LA-12',
  'LA-13',
  'LA-14',
];

const SCENARIO_LIKE = /^[A-Z]{2}-\d{2}[a-z]?: /;
const D10_CONTROL_SUFFIX =
  'is rejected for exactly the stated reason, and the normal executor passes';

/**
 * Child requirements. `exact`: full-title equality. `prefix`: the title begins with the text (M-2 and the scenario ids).
 * `suffix` with `count`: the title ends with the text, exactly `count` records. Each requirement must match exactly once.
 */
export const MARKERS = [
  {
    id: 'M-1',
    title:
      'S0-09 golden scenarios, Tier D, C and V (WP-C1 to WP-D) (real PostgreSQL, one database each)',
    gated: false,
    children: [
      {
        exact: 'selects exactly the authorized scenarios, each declared by S0-08 and none the race',
      },
      ...SCENARIO_IDS.map((id) => ({ prefix: `${id}: `, label: `scenario ${id}` })),
      { exact: 'every database this run created is gone' },
    ],
  },
  {
    id: 'M-2',
    title:
      'S0-09 WP-F2 replay and seeded shuffle (real PostgreSQL, one database per scenario per pass)',
    gated: false,
    children: [
      { prefix: 'the catalogue is the 46 S0-08 scenarios' },
      { prefix: 'original pass' },
      { prefix: 'replay pass' },
      { prefix: 'shuffled pass' },
      { prefix: 'every database of the three passes' },
    ],
  },
  {
    id: 'M-3',
    title: 'S0-09 WP-G1 D10 deviating-executor negative controls (real PostgreSQL)',
    gated: false,
    children: [
      {
        exact:
          'has the controls it claims: unique, on catalogued scenarios, in several distinct error classes',
      },
      { suffix: D10_CONTROL_SUFFIX, count: 9, label: 'D10 control records' },
      {
        exact:
          'a deviation that changes nothing is not rejected: the controls do not fail by construction',
      },
      { exact: 'every database of the controls is gone' },
    ],
  },
  {
    id: 'M-4',
    title: 'S0-09 WP-G3-F1 LA-12 race helper: the results-timeout path (real PostgreSQL)',
    gated: false,
    children: [
      {
        exact:
          'a deterministic results timeout is a reported failure that ends only the writers, crashes nothing and cleans up',
      },
    ],
  },
  {
    id: 'M-5',
    title: 'S0-09 WP-A G1: id and clock consumption characterization (real PostgreSQL)',
    gated: false,
    children: [
      {
        exact: 'observes every path and reports each divergence from the source-reading hypothesis',
      },
      { exact: 'keeps the issuer clock separate from the service clock' },
      { exact: 'a strict script refuses a reading beyond the script' },
      { exact: 'seeds the exact S0-08 entity states and leaves no audit row' },
      { exact: 'every database this run created is gone' },
    ],
  },
  {
    id: 'M-6',
    title: 'S0-09 WP-E1 LA-12 concurrency characterization (one bounded attempt)',
    gated: true,
    children: [],
  },
  {
    id: 'M-7',
    title: 'S0-09 WP-E2 G5 feasibility: 20 consecutive isolated LA-12 runs',
    gated: true,
    children: [],
  },
];

const SUMMARY_KEYS = [
  'tests',
  'suites',
  'pass',
  'fail',
  'cancelled',
  'skipped',
  'todo',
  'duration_ms',
];
const MUST_BE_ZERO = ['fail', 'cancelled', 'skipped', 'todo'];

// ---- parsing -------------------------------------------------------------------------------------------------------------

const HEADER = /^( *)# Subtest: (.*)$/;
const RECORD = /^( *)(not ok|ok) (\d+) - (.*)$/;
const RECORD_LIKE = /^( *)(not ok|ok)(?: |$)/;
const PLAN = /^( *)1\.\.(\d+)\s*$/;
const YAML_START = /^ *---\s*$/;
const YAML_END = /^ *\.\.\.\s*$/;
const SUMMARY = /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\S+)\s*$/;
const DIRECTIVE = /#\s*(skip|todo)\b/i;
const GATED_OUTPUT = /G5 run \d+\/\d+:|G5 completed \d+\/\d+ runs/;

/** Splits a record title from its directive. A line containing `# SKIP` or `# TODO` (any case) has a directive. */
function splitDirective(rawTitle) {
  const match = DIRECTIVE.exec(rawTitle);
  if (match === null) return { title: rawTitle.trim(), directive: null, reason: '' };
  return {
    title: rawTitle.slice(0, match.index).trim(),
    directive: match[1].toUpperCase(),
    reason: rawTitle.slice(match.index + match[0].length).trim(),
  };
}

/** Parses one TAP stream into a tree. Violations are collected, never thrown. */
function parseStream(lines, firstLine, index, violations) {
  const top = [];
  const stack = [];
  const summary = new Map();
  let plan = null;
  let inYaml = false;
  const add = (code, message, line) =>
    violations.push({ code, message: `stream ${index + 1}: ${message}`, line });

  const unclosed = (scope, line) =>
    add(
      'truncated-record',
      `"${scope.title}" has a header but no result record`,
      line ?? scope.line,
    );

  lines.forEach((text, offset) => {
    const line = firstLine + offset;
    if (inYaml) {
      if (YAML_END.test(text)) inYaml = false;
      return;
    }
    if (YAML_START.test(text)) {
      inYaml = true;
      return;
    }
    const summaryMatch = SUMMARY.exec(text);
    if (summaryMatch !== null) {
      const [, key, value] = summaryMatch;
      if (summary.has(key))
        add('ambiguous-summary', `the summary line "# ${key}" appears twice`, line);
      summary.set(key, { value, line });
      return;
    }
    const header = HEADER.exec(text);
    const record = RECORD.exec(text);
    const planMatch = PLAN.exec(text);
    const indent = (header ?? record ?? planMatch)?.[1].length ?? 0;
    if ((header ?? record ?? planMatch) !== null && indent % 4 !== 0) {
      add(
        'invalid-indentation',
        `an indentation of ${indent} spaces is not a multiple of four`,
        line,
      );
    }
    const depth = Math.floor(indent / 4);

    if (header !== null) {
      if (depth > stack.length) {
        add(
          'structure',
          `the header "${header[2]}" is nested ${depth} deep under ${stack.length} open scopes`,
          line,
        );
      }
      while (stack.length > depth) unclosed(stack.pop(), line);
      stack.push({ title: header[2].trim(), depth: stack.length, children: [], plan: null, line });
      return;
    }
    if (record !== null) {
      const { title, directive, reason } = splitDirective(record[4]);
      while (stack.length - 1 > depth) unclosed(stack.pop(), line);
      let children = [];
      let scopePlan = null;
      if (stack.length - 1 === depth) {
        const scope = stack.pop();
        if (scope.title !== title) {
          add(
            'title-mismatch',
            `the header "${scope.title}" is closed by the record "${title}"`,
            line,
          );
        }
        children = scope.children;
        scopePlan = scope.plan;
      } else {
        add(
          'record-without-header',
          `the record "${title}" has no matching "# Subtest:" header`,
          line,
        );
      }
      const node = {
        title,
        status: record[2],
        number: Number(record[3]),
        directive,
        reason,
        depth,
        line,
        children,
        plan: scopePlan,
      };
      if (scopePlan !== null && scopePlan !== children.length) {
        add(
          'plan-mismatch',
          `"${title}" plans ${scopePlan} records but has ${children.length}`,
          line,
        );
      }
      (stack.length > 0 ? stack[stack.length - 1].children : top).push(node);
      return;
    }
    if (planMatch !== null) {
      const count = Number(planMatch[2]);
      if (depth === 0) plan = count;
      else if (stack[depth - 1] !== undefined) stack[depth - 1].plan = count;
      else add('structure', `a plan 1..${count} at depth ${depth} has no open scope`, line);
      return;
    }
    if (RECORD_LIKE.test(text)) {
      add('malformed-record', `an unparseable result line: "${text.trim()}"`, line);
    }
  });

  while (stack.length > 0) unclosed(stack.pop());
  if (plan !== null && plan !== top.length) {
    add(
      'plan-mismatch',
      `the stream plans ${plan} top-level records but has ${top.length}`,
      firstLine,
    );
  }
  if (inYaml)
    add('truncated-record', 'a YAML block was never closed', firstLine + lines.length - 1);
  return { index, top, summary, plan, firstLine };
}

/** Splits the captured log into TAP streams at `TAP version 13`. The text before the first stream is not TAP. */
function splitStreams(text) {
  const lines = text.split(/\r?\n/);
  const starts = [];
  lines.forEach((line, i) => {
    if (line.trim() === 'TAP version 13') starts.push(i);
  });
  return starts.map((start, i) => ({
    lines: lines.slice(start + 1, i + 1 < starts.length ? starts[i + 1] : lines.length),
    firstLine: start + 2,
  }));
}

function* walk(nodes, path = []) {
  for (const node of nodes) {
    const here = [...path, node.title];
    yield { node, path: here };
    yield* walk(node.children, here);
  }
}

// ---- the rules (specification 7.3) --------------------------------------------------------------------------------------

/** Counts how many direct children satisfy one requirement. */
function matches(requirement, child) {
  if (requirement.exact !== undefined) return child.title === requirement.exact;
  if (requirement.prefix !== undefined) return child.title.startsWith(requirement.prefix);
  return child.title.endsWith(requirement.suffix);
}

const describeRequirement = (r) =>
  r.label ??
  (r.exact !== undefined
    ? `"${r.exact}"`
    : r.prefix !== undefined
      ? `"${r.prefix}…"`
      : `"…${r.suffix}"`);

/**
 * Analyzes a captured `pnpm db:test` log. Returns `{ ok, violations, inventory }`. Every violation has a stable `code`,
 * a message and a line number in the log. Nothing here throws on bad input.
 */
export function analyzeLog(text) {
  const violations = [];
  const fail = (code, message, line = 0) => violations.push({ code, message, line });
  if (typeof text !== 'string' || text.trim() === '') {
    fail('empty-log', 'the log is empty');
    return { ok: false, violations, inventory: { streams: [], markers: {} } };
  }

  const streamSources = splitStreams(text);
  if (streamSources.length !== EXPECTED_STREAMS) {
    fail(
      'stream-count',
      `${streamSources.length} TAP streams found, exactly ${EXPECTED_STREAMS} are required (one per db:test stage)`,
    );
  }
  const streams = streamSources.map((source, i) =>
    parseStream(source.lines, source.firstLine, i, violations),
  );

  // stage summaries (rule 10, 7.3.1)
  const inventoryStreams = streams.map((stream) => {
    const counts = {};
    for (const key of SUMMARY_KEYS) {
      const entry = stream.summary.get(key);
      if (entry === undefined) {
        fail(
          'incomplete-summary',
          `stream ${stream.index + 1}: the summary line "# ${key}" is missing`,
        );
        continue;
      }
      const value = Number(entry.value);
      if (!Number.isFinite(value)) {
        fail(
          'incomplete-summary',
          `stream ${stream.index + 1}: "# ${key} ${entry.value}" is not a number`,
          entry.line,
        );
        continue;
      }
      counts[key] = value;
      if (MUST_BE_ZERO.includes(key) && value !== 0) {
        fail(
          'summary-nonzero',
          `stream ${stream.index + 1}: "# ${key} ${value}" must be 0`,
          entry.line,
        );
      }
    }
    return {
      stream: stream.index + 1,
      ...counts,
      topLevelRecords: stream.top.length,
      topLevelSuites: stream.top.filter((n) => n.children.length > 0).length,
    };
  });

  const all = streams.flatMap((stream) => [...walk(stream.top)]);

  // rule 7: no failure at any depth
  for (const { node, path } of all) {
    if (node.status === 'not ok') {
      fail('failed-test', `a failing record: ${path.join(' > ')}`, node.line);
    }
  }

  // rule 6: no skip or TODO record, except the depth-0 records of M-6 and M-7
  const gatedTitles = new Set(MARKERS.filter((m) => m.gated).map((m) => m.title));
  const directives = [];
  for (const { node, path } of all) {
    if (node.directive === null) continue;
    directives.push({
      directive: node.directive,
      depth: node.depth,
      path: path.join(' > '),
      line: node.line,
    });
    const permitted = node.depth === 0 && node.directive === 'SKIP' && gatedTitles.has(node.title);
    if (!permitted) {
      fail(
        'unexpected-directive',
        `an unexpected ${node.directive} record at depth ${node.depth}: ${path.join(' > ')}`,
        node.line,
      );
    }
  }

  // rules 5, 8, 9: the markers
  const markers = {};
  let scenarioIds = [];
  for (const marker of MARKERS) {
    const everywhere = all.filter(({ node }) => node.title === marker.title);
    const topLevel = everywhere.filter(({ node }) => node.depth === 0);
    if (everywhere.length > topLevel.length) {
      fail(
        'marker-not-top-level',
        `${marker.id} "${marker.title}" also appears nested below the top level`,
      );
    }
    if (topLevel.length === 0) {
      fail('missing-marker', `${marker.id} is missing: "${marker.title}"`);
      continue;
    }
    if (topLevel.length > 1) {
      fail(
        'duplicate-marker',
        `${marker.id} appears ${topLevel.length} times (a runner imported without its guard?): "${marker.title}"`,
        topLevel[1].node.line,
      );
      continue;
    }
    const { node } = topLevel[0];
    markers[marker.id] = {
      title: marker.title,
      status: node.status,
      directive: node.directive,
      children: node.children.length,
      plan: node.plan,
    };
    if (marker.gated) {
      if (node.directive !== 'SKIP' || node.status !== 'ok') {
        fail(
          'gated-executed',
          `${marker.id} must be skipped (ok with # SKIP) but it ran: "${marker.title}"`,
          node.line,
        );
      }
      if (node.children.length > 0) {
        fail(
          'gated-with-children',
          `${marker.id} is skipped as a whole and must have no children`,
          node.line,
        );
      }
      continue;
    }
    if (node.status !== 'ok' || node.directive !== null) {
      fail(
        'required-not-passing',
        `${marker.id} must be ok without a directive: "${marker.title}"`,
        node.line,
      );
    }
    if (node.children.length === 0) {
      fail(
        'required-without-children',
        `${marker.id} has no child records, so nothing ran in it`,
        node.line,
      );
    }
    if (node.plan === null) {
      fail('missing-plan', `${marker.id} has no plan line for its children`, node.line);
    }
    for (const requirement of marker.children) {
      const found = node.children.filter((child) => matches(requirement, child));
      const wanted = requirement.count ?? 1;
      if (found.length !== wanted) {
        fail(
          found.length < wanted ? 'missing-child' : 'duplicate-child',
          `${marker.id}: ${describeRequirement(requirement)} must appear ${wanted} time(s) but appears ${found.length}`,
          node.line,
        );
      }
    }
    if (marker.id === 'M-1') {
      scenarioIds = node.children
        .filter((child) => SCENARIO_LIKE.test(child.title))
        .map((child) => child.title.split(': ')[0]);
      for (const child of node.children) {
        if (
          SCENARIO_LIKE.test(child.title) &&
          !SCENARIO_IDS.some((id) => child.title.startsWith(`${id}: `))
        ) {
          fail(
            'unknown-scenario',
            `M-1 has a scenario record outside the catalogue: "${child.title}"`,
            child.line,
          );
        }
      }
    }
  }

  // rule 9: a gated entry produced no output
  text.split(/\r?\n/).forEach((line, i) => {
    if (GATED_OUTPUT.test(line))
      fail('gated-output', `a gated G5 output line is present: "${line.trim()}"`, i + 1);
  });

  const inventory = {
    streams: inventoryStreams,
    totals: {
      tests: inventoryStreams.reduce((sum, s) => sum + (s.tests ?? 0), 0),
      pass: inventoryStreams.reduce((sum, s) => sum + (s.pass ?? 0), 0),
    },
    markers,
    skipRecords: directives,
    scenarioIds,
  };
  return { ok: violations.length === 0, violations, inventory };
}

export function formatReport({ ok, violations, inventory }) {
  const lines = [];
  if (ok) {
    const totals = inventory.totals;
    const stages = inventory.streams.map((s) => `${s.stream}:${s.tests}`).join(' ');
    lines.push(
      `PASS: test discovery contract holds (${inventory.streams.length} streams, ${totals.tests} tests, ${totals.pass} passed; per stage ${stages}; ${inventory.skipRecords.length} permitted gated skips; ${inventory.scenarioIds.length} scenarios).`,
    );
  } else {
    lines.push(`FAIL: ${violations.length} violation(s) of the test discovery contract:`);
    for (const v of violations)
      lines.push(`  [${v.code}]${v.line ? ` (log line ${v.line})` : ''} ${v.message}`);
  }
  return lines.join('\n');
}

// ---- command line ----------------------------------------------------------------------------------------------------------

export function main(argv) {
  const args = argv.slice(2);
  let logPath;
  let inventoryPath;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--inventory') inventoryPath = args[(i += 1)];
    else if (logPath === undefined && !args[i].startsWith('--')) logPath = args[i];
    else {
      console.error('usage: check-test-discovery.mjs <log-file> [--inventory <file>]');
      return 2;
    }
  }
  if (logPath === undefined || (args.includes('--inventory') && inventoryPath === undefined)) {
    console.error('usage: check-test-discovery.mjs <log-file> [--inventory <file>]');
    return 2;
  }
  let text = '';
  let unreadable = null;
  try {
    text = readFileSync(logPath, 'utf8');
  } catch (error) {
    unreadable = error instanceof Error ? error.message : String(error);
  }
  const result = unreadable === null ? analyzeLog(text) : analyzeLog('');
  if (unreadable !== null)
    result.violations.unshift({ code: 'unreadable-log', message: unreadable, line: 0 });
  console.log(formatReport(result));
  if (inventoryPath !== undefined) {
    writeFileSync(inventoryPath, `${JSON.stringify({ ok: result.ok, ...result }, null, 2)}\n`);
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv);
}
