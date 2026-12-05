/**
 * S0-10 D-M-F4: the structured result stream of one test stage. It is loaded by the Node test runner as a SECOND reporter
 * (`--test-reporter=<this file> --test-reporter-destination=<file>`), next to the unchanged TAP reporter on stdout, by
 * `run-test-stage.mjs`. It writes one JSON object per line:
 *
 *   {"t":"pass"|"fail", "name", "nesting", "file", "kind":"test"|"suite", "skip", "todo", "error"}  every finished test or suite
 *   {"t":"summary", "file": <path>|null, "success", "counts": {...}}                                the runner's own summaries
 *   {"t":"end"}                                                                                      once, when the stream ends
 *
 * A failed `after` hook, a failed suite and a cancelled test arrive as `fail` records even when the runner's exit code and its
 * `# fail` counter stay 0 (Node 22 does that for a failing suite hook). The `end` record proves that this reporter saw the whole
 * run: a missing, repeated or non-final `end` record is incomplete evidence.
 */
export default async function* testStageReporter(source) {
  for await (const event of source) {
    if (event.type === 'test:pass' || event.type === 'test:fail') {
      const { name, nesting, file, skip, todo, details } = event.data;
      const error = details?.error;
      yield `${JSON.stringify({
        t: event.type === 'test:pass' ? 'pass' : 'fail',
        name,
        nesting,
        file: file ?? null,
        kind: details?.type ?? null,
        skip: skip !== undefined && skip !== false,
        todo: todo !== undefined && todo !== false,
        error: error
          ? String(error.cause?.message ?? error.message ?? error).slice(0, 300)
          : undefined,
      })}\n`;
    } else if (event.type === 'test:summary') {
      yield `${JSON.stringify({
        t: 'summary',
        file: event.data.file ?? null,
        success: event.data.success,
        counts: event.data.counts,
      })}\n`;
    }
  }
  yield `${JSON.stringify({ t: 'end' })}\n`;
}
