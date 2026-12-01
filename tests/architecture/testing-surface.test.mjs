import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  analyzeEntrypoint,
  createSurfaceProgram,
} from '../../scripts/architecture/type-surface.mjs';
import { workspaceSourcePaths } from '../../scripts/architecture/surfaces.mjs';
import { loadWorkspace } from '../../scripts/architecture/workspace.mjs';

/**
 * The public type surface of `@sdris/testing` (S0-08). This is a new, independent file: it reuses
 * `createSurfaceProgram` and `analyzeEntrypoint` and changes no existing test, no checker rule and no matrix.
 * It pins the exact exports and asserts that no identity, module or persistence type is reachable from them.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const testingSrc = path.join(repoRoot, 'packages/testing/src');
const packages = loadWorkspace(repoRoot);
const databaseDirs = packages.filter((p) => p.layer === 'infrastructure').map((p) => p.dir);

/** The complete, pinned export list of `@sdris/testing`. Types and values are listed together. */
const PINNED_EXPORTS = [
  'ENTITY_IDS',
  'ENTITY_REFS',
  'MISSING_ENTITY_REFS',
  'MISSING_ORDINAL',
  'buildEntityFixtures',
  'buildScenarios',
  'createSequentialIdSource',
  'createSyntheticClock',
  'entityId',
  'isEntityRef',
  'isFixtureEntityRef',
  'syntheticId',
  'syntheticTimestamp',
  // types
  'AuditActionCategory',
  'EntityFixtures',
  'EntityKind',
  'EntityRef',
  'FixtureEntityRef',
  'IdentifiedEntityRef',
  'InvalidByTypeLinkRequest',
  'InvalidByTypeScenario',
  'MissingEntityRef',
  'Operation',
  'OrdinaryScenario',
  'PrincipalKey',
  'RaceScenario',
  'RequestByOperation',
  'RequestOf',
  'Scenario',
  'ScenarioClass',
  'ScenarioOutcome',
  'ScenarioRequirement',
].sort();

const FORBIDDEN_EXPORT_NAMES =
  /actor|handle|credential|token|permission|secret|password|resolver|issuer|principal(?!Key)|investigation(?!Case)|persistence|database|drizzle/i;

function analyse(srcDir) {
  const entry = path.join(srcDir, 'index.ts');
  const program = createSurfaceProgram([entry], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: false,
    paths: workspaceSourcePaths(packages),
  });
  return analyzeEntrypoint(program, entry, {
    infrastructureDirs: [],
    databaseDirs,
    databaseSpecifiers: ['@sdris/database'],
    approvedDatabaseTypes: [],
    requireExplicitReturnTypes: true,
  });
}

/** A copy of the package source in a temporary directory, with `index.ts` rewritten. Never touches the repo. */
function variant(rewriteIndex) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sdris-testing-surface-'));
  cpSync(testingSrc, dir, { recursive: true });
  const indexFile = path.join(dir, 'index.ts');
  writeFileSync(indexFile, rewriteIndex(readFileSync(indexFile, 'utf8')));
  try {
    return analyse(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const actual = analyse(testingSrc);

test('@sdris/testing exports exactly the pinned surface', () => {
  assert.deepEqual([...actual.exports].sort(), PINNED_EXPORTS);
});

test('no export name suggests an identity capability, an identity module type or a persistence type', () => {
  assert.deepEqual(
    actual.exports.filter((name) => FORBIDDEN_EXPORT_NAMES.test(name)),
    [],
  );
});

test('the type graph reaches no module, identity or persistence type, and every function declares its return type', () => {
  assert.deepEqual(actual.leaks, []);
  assert.deepEqual(actual.declarationLeaks, []);
  assert.deepEqual(actual.missingReturnTypes, []);
  assert.ok(actual.declarationText, 'a declaration is generated for the entrypoint');
  assert.doesNotMatch(
    actual.declarationText,
    /@sdris\/(investigation|database)|identity|drizzle|ActorHandle|infrastructure/,
  );
});

test('the package source imports only the contracts and the shared kernel', () => {
  for (const file of readdirSync(testingSrc)) {
    const text = readFileSync(path.join(testingSrc, file), 'utf8');
    const specifiers = [...text.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    for (const specifier of specifiers) {
      assert.ok(
        specifier.startsWith('./') ||
          specifier === '@sdris/contracts' ||
          specifier === '@sdris/shared-kernel',
        `${file} imports ${specifier}`,
      );
    }
  }
});

test('production isolation: only apps/api lists @sdris/testing, and only as a devDependency', () => {
  const holders = [];
  for (const pkg of packages) {
    const manifest = JSON.parse(readFileSync(path.join(pkg.dir, 'package.json'), 'utf8'));
    for (const field of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ]) {
      if (manifest[field]?.['@sdris/testing'] !== undefined) holders.push(`${pkg.name}:${field}`);
    }
  }
  assert.deepEqual(holders, ['@sdris/api:devDependencies']);
  const testing = JSON.parse(
    readFileSync(path.join(repoRoot, 'packages/testing/package.json'), 'utf8'),
  );
  assert.deepEqual(Object.keys(testing.dependencies ?? {}).sort(), [
    '@sdris/contracts',
    '@sdris/shared-kernel',
  ]);
  const build = JSON.parse(
    readFileSync(path.join(repoRoot, 'apps/api/tsconfig.build.json'), 'utf8'),
  );
  assert.ok(
    build.exclude.includes('**/*.spec.ts'),
    'the production build excludes the spec files that import @sdris/testing',
  );
});

// ---- mutation checks: the surface test must notice a changed surface --------------------------------------------

test('mutation: adding an export is detected', () => {
  const added = variant((text) => `${text}\nexport const injectedExport = 1;\n`);
  assert.ok(added.exports.includes('injectedExport'));
  assert.notDeepEqual([...added.exports].sort(), PINNED_EXPORTS);
});

test('mutation: dropping an export is detected', () => {
  const dropped = variant((text) =>
    text
      .replace('  syntheticTimestamp,\n', '')
      .replace(
        "export { createSyntheticClock, syntheticTimestamp } from './time';",
        "export { createSyntheticClock } from './time';",
      ),
  );
  assert.ok(!dropped.exports.includes('syntheticTimestamp'));
  assert.notDeepEqual([...dropped.exports].sort(), PINNED_EXPORTS);
});

test('mutation: a forbidden identity export name is detected', () => {
  const leaked = variant((text) => `${text}\nexport type ActorHandle = string;\n`);
  assert.ok(leaked.exports.filter((n) => FORBIDDEN_EXPORT_NAMES.test(n)).includes('ActorHandle'));
});

test('mutation: a re-exported module or persistence type is detected by the type graph', () => {
  const leaked = variant(
    (text) => `${text}\nexport type { InvestigationService } from '@sdris/investigation';\n`,
  );
  assert.ok(
    leaked.exports.includes('InvestigationService') &&
      !PINNED_EXPORTS.includes('InvestigationService'),
  );
});

test('mutation: a function without an explicit return type is detected', () => {
  const implicit = variant((text) => `${text}\nexport function implicitReturn() { return 1; }\n`);
  assert.deepEqual(implicit.missingReturnTypes, ['implicitReturn']);
});
