import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const SRC = path.resolve(__dirname, '..');

function resolveRelative(from: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(from), specifier);
  for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')])
    if (existsSync(candidate)) return candidate;
  return null;
}

/** Every source file reachable from the public entrypoint through relative imports and re-exports. */
function reachableFromPublic(): string[] {
  const seen = new Set<string>();
  const queue = [path.join(SRC, 'public', 'index.ts')];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const target = resolveRelative(file, m[1] as string);
      if (target !== null) queue.push(target);
    }
  }
  return [...seen].map((f) => path.relative(SRC, f));
}

test('nothing reachable from the public entrypoint comes from the test helpers or the infrastructure adapters', () => {
  const reachable = reachableFromPublic();
  assert.ok(reachable.length > 10);
  assert.deepEqual(
    reachable.filter((f) => f.startsWith('testing' + path.sep)),
    [],
  );
  assert.deepEqual(
    reachable.filter((f) => f.endsWith('.spec.ts')),
    [],
  );
  assert.deepEqual(
    reachable.filter((f) => f.startsWith('infrastructure' + path.sep)),
    [],
  );
});

test('the build configuration excludes the test helpers and specs from any production output', () => {
  const config = JSON.parse(
    readFileSync(path.resolve(SRC, '..', 'tsconfig.build.json'), 'utf8'),
  ) as { exclude: string[] };
  assert.ok(config.exclude.includes('src/testing/**'));
  assert.ok(config.exclude.includes('src/**/*.spec.ts'));
});

test('the domain layer does not import from the application layer', () => {
  const offenders: string[] = [];
  for (const file of reachableFromPublic().filter((f) => f.startsWith('domain' + path.sep))) {
    const text = readFileSync(path.join(SRC, file), 'utf8');
    if (/from\s+['"]\.\.\/application\//.test(text)) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
});
