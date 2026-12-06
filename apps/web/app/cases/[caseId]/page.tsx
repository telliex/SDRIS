import Link from 'next/link';
import { ApiError, listCaseBatches } from '../../../lib/api';

export const dynamic = 'force-dynamic';

/** Case view: the imports and findings associated with an investigation case id. */
export default async function CasePage({ params }: { params: Promise<{ caseId: string }> }) {
  const { caseId } = await params;
  let batches;
  try {
    batches = await listCaseBatches(caseId);
  } catch (error) {
    return (
      <p className="error">
        {error instanceof ApiError
          ? `${error.code}: ${error.message}`
          : 'The API could not be reached.'}
      </p>
    );
  }
  return (
    <>
      <h1>Investigation case</h1>
      <p className="note">case {caseId}</p>
      <h2>Linked imports ({batches.length})</h2>
      {batches.length === 0 && <p>No import is linked to this case.</p>}
      <ul>
        {batches.map((b) => (
          <li key={b.id}>
            <Link href={`/batches/${b.id}`}>
              {new Date(b.createdAt).toISOString().slice(0, 19)} UTC · {b.method}
            </Link>{' '}
            — {b.findingCount} findings, {b.failedTestCount} failed tests
          </li>
        ))}
      </ul>
    </>
  );
}
