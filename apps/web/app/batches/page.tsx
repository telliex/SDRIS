import Link from 'next/link';
import { ApiError, listBatches } from '../../lib/api';

export const dynamic = 'force-dynamic';

export default async function BatchesPage() {
  let batches;
  try {
    batches = await listBatches();
  } catch (error) {
    return (
      <>
        <h1>Import history</h1>
        <p className="error">
          {error instanceof ApiError
            ? `${error.code}: ${error.message}`
            : 'The API could not be reached.'}
        </p>
      </>
    );
  }
  return (
    <>
      <h1>Import history</h1>
      {batches.length === 0 ? (
        <p>
          Nothing imported yet. <Link href="/import">Import logs →</Link>
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Imported</th>
              <th>Method</th>
              <th>Label / SN</th>
              <th>Logs</th>
              <th>Findings</th>
              <th>Failed tests</th>
              <th>Case</th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.id}>
                <td>
                  <Link href={`/batches/${b.id}`}>
                    {new Date(b.createdAt).toISOString().replace('T', ' ').slice(0, 19)} UTC
                  </Link>
                </td>
                <td>{b.method}</td>
                <td>
                  {b.label ?? '—'}
                  {b.serialNumber ? ` · SN ${b.serialNumber} (unverified)` : ' · no SN'}
                </td>
                <td>{b.logCount}</td>
                <td>{b.findingCount}</td>
                <td>{b.failedTestCount}</td>
                <td>{b.caseId ? <Link href={`/cases/${b.caseId}`}>linked</Link> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
