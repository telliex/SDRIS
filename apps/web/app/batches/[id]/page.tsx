import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CaseLink } from '../../_components/case-link';
import { FindingCard } from '../../_components/finding-card';
import { ApiError, getBatch } from '../../../lib/api';

export const dynamic = 'force-dynamic';

export default async function BatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let batch;
  try {
    batch = await getBatch(id);
  } catch (error) {
    return (
      <p className="error">
        {error instanceof ApiError
          ? `${error.code}: ${error.message}`
          : 'The API could not be reached.'}
      </p>
    );
  }
  if (batch === null) notFound();

  const findings = batch.logs.flatMap((l) => l.findings);
  return (
    <>
      <h1>Import result</h1>
      <p className="note">
        batch {batch.id} · {batch.method} · {new Date(batch.createdAt).toISOString()}
        {batch.archiveName ? ` · archive ${batch.archiveName}` : ''}
      </p>
      <p>
        {batch.identityStatus === 'UNKNOWN'
          ? 'No serial or part number was given: the findings are not associated with any unit.'
          : `Declared (unverified): SN ${batch.serialNumber ?? '—'} · PN ${batch.partNumber ?? '—'}`}
      </p>
      <CaseLink batchId={batch.id} caseId={batch.caseId} />

      <h2>Detected metadata</h2>
      <table>
        <thead>
          <tr>
            <th>Source</th>
            <th>Size</th>
            <th>Lines (recognised)</th>
            <th>Detected</th>
            <th>Parser revision</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {batch.logs.map((l) => (
            <tr key={l.id}>
              <td>
                {l.name}
                {l.duplicateOfLogId ? <span className="pill"> duplicate content</span> : null}
              </td>
              <td>{l.sizeBytes} B</td>
              <td>
                {l.lineCount} ({l.recognizedLineCount})
              </td>
              <td>{l.detectedKinds.join(', ') || '—'}</td>
              <td>{l.parserRevision}</td>
              <td>{l.status}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {batch.rejectedEntries.length > 0 && (
        <>
          <h2>Skipped inputs</h2>
          <ul>
            {batch.rejectedEntries.map((r) => (
              <li key={r.name}>
                {r.name} — {r.reason}: {r.detail}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Test results</h2>
      {batch.logs.every((l) => l.testResults.length === 0) ? (
        <p className="note">No IST/SAT summary lines were recognised.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Stage</th>
              <th>Test</th>
              <th>Result (as logged)</th>
              <th>Lines</th>
            </tr>
          </thead>
          <tbody>
            {batch.logs.flatMap((l) =>
              l.testResults.map((t) => (
                <tr key={t.id}>
                  <td>{t.stage}</td>
                  <td>{t.testName}</td>
                  <td>{t.result}</td>
                  <td>
                    {l.name}:{t.lineStart}
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      )}
      <p className="note">
        Results are what the log states; the official PASS/FAIL belongs to the manufacturing test
        system.
      </p>

      <h2>Findings ({findings.length})</h2>
      {findings.length === 0 && <p>No findings were produced from the recognised content.</p>}
      {findings.map((f) => (
        <FindingCard key={f.id} finding={f} />
      ))}

      {batch.logs.some((l) => l.unparsed.length > 0) && (
        <>
          <h2>Unparsed or unsupported sections</h2>
          <ul>
            {batch.logs.flatMap((l) =>
              l.unparsed.map((u, i) => (
                <li key={`${l.id}-${i}`}>
                  {l.name}: {u.reason}
                  {u.lineStart > 0 ? ` (lines ${u.lineStart}–${u.lineEnd})` : ''}
                  {u.excerpt ? <pre className="evidence">{u.excerpt}</pre> : null}
                </li>
              )),
            )}
          </ul>
        </>
      )}
      <p>
        <Link href="/batches">← Import history</Link>
      </p>
    </>
  );
}
