#!/usr/bin/env node
// Live smoke test of the MVP flow: web proxy -> API -> Evidence service -> PostgreSQL -> findings -> rendered web pages.
// Needs the API (API_URL, default http://127.0.0.1:4000) and the web app (WEB_URL, default http://127.0.0.1:3000) running
// against a migrated local database. Synthetic fixtures only. Exits non-zero on the first failed check.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = process.env.WEB_URL ?? 'http://127.0.0.1:3000';
const fixtures = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'fixtures',
  'synthetic',
  'mvp-v1',
);
const read = (f) => readFileSync(path.join(fixtures, f));
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  -> ${detail}`}`);
  if (!ok) failures += 1;
};

async function importVia(route, form) {
  const response = await fetch(`${WEB}/backend/imports/${route}`, { method: 'POST', body: form });
  const body = await response.json();
  if (!response.ok) throw new Error(`${route}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}
const page = async (p) => (await fetch(`${WEB}${p}`)).text();

// Scenario 1: DIMM failure, three files in one batch.
{
  const form = new FormData();
  for (const name of ['sel.txt', 'dmesg.txt', 'ist-summary.txt']) {
    form.append('files', new Blob([read(`scenario-1-dimm/${name}`)]), name);
  }
  const batch = await importVia('files', form);
  const findings = batch.logs.flatMap((l) => l.findings);
  check(
    'S1 DIMM: memory findings with DIMM_A1 and original evidence',
    findings.some(
      (f) =>
        f.category === 'MEMORY' &&
        f.location?.label === 'DIMM_A1' &&
        f.evidence.excerpt.includes('DIMM_A1'),
    ),
  );
  check(
    'S1 DIMM: all findings are DRAFT',
    findings.every((f) => f.status === 'DRAFT'),
  );
  const html = await page(`/batches/${batch.id}`);
  check(
    'S1 DIMM: result page shows the finding and the evidence excerpt',
    html.includes('DIMM_A1') && html.includes('Evidence') && html.includes('ECC_UNCORRECTABLE'),
  );
  check(
    'S1 DIMM: history lists the batch',
    (await page('/batches')).includes(`/batches/${batch.id}`),
  );
}

// Scenario 2: NVMe failure, one ZIP (build it with `pnpm mvp:demo`).
{
  const form = new FormData();
  form.set(
    'archive',
    new Blob([readFileSync(path.join(fixtures, 'out', 'scenario-2-nvme.zip'))]),
    'scenario-2-nvme.zip',
  );
  const batch = await importVia('zip', form);
  const tests = batch.logs.flatMap((l) => l.testResults);
  const findings = batch.logs.flatMap((l) => l.findings);
  check(
    'S2 NVMe: failed SAT test recorded',
    tests.some((t) => t.result === 'FAIL' && t.stage === 'SAT'),
  );
  check(
    'S2 NVMe: NVMe evidence with a logical device label',
    findings.some((f) => f.category === 'STORAGE' && f.location?.label === 'nvme0n1'),
  );
  check(
    'S2 NVMe: ZIP provenance kept',
    batch.logs.every(
      (l) => l.sourceKind === 'ZIP_ENTRY' && l.archiveName === 'scenario-2-nvme.zip',
    ),
  );
  const html = await page(`/batches/${batch.id}`);
  check(
    'S2 NVMe: result page shows the failed test and NVMe finding',
    html.includes('fio_nvme_randrw') && html.includes('nvme0n1'),
  );
}

// Scenario 3: pasted text without SN.
{
  const form = new FormData();
  form.set('text', new Blob([read('scenario-3-raw-text/paste.txt')]), 'text');
  const batch = await importVia('text', form);
  const findings = batch.logs.flatMap((l) => l.findings);
  check(
    'S3 raw text: findings drafted without SN/PN',
    batch.identityStatus === 'UNKNOWN' && findings.length >= 3,
  );
  check(
    'S3 raw text: findings are unassociated',
    findings.every((f) => f.caseId === null),
  );
  // Decision and case link through the proxy.
  const decide = await fetch(`${WEB}/backend/findings/${findings[0].id}/decision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'ACCEPTED' }),
  });
  check(
    'S3 raw text: explicit acceptance works',
    decide.ok && (await decide.json()).status === 'ACCEPTED',
  );
  const caseId = '01930000-0000-7000-8000-00000000d3a0';
  const link = await fetch(`${WEB}/backend/imports/${batch.id}/case`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ caseId }),
  });
  check('S3 raw text: batch linked to a case id', link.ok && (await link.json()).caseId === caseId);
  const casePage = await page(`/cases/${caseId}`);
  check(
    'S3 raw text: case view lists the linked import',
    casePage.includes(`/batches/${batch.id}`),
  );
}

console.log(failures === 0 ? '\nSMOKE PASS' : `\nSMOKE FAIL (${failures} failed)`);
process.exit(failures === 0 ? 0 : 1);
