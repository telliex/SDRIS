'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FindingDraftDto } from '@sdris/contracts';

export function FindingCard({ finding }: { finding: FindingDraftDto }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: 'ACCEPTED' | 'REJECTED') {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/backend/findings/${finding.id}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      if (!response.ok) setError(`The decision was not saved (${response.status}).`);
      else router.refresh();
    } catch {
      setError('The API could not be reached.');
    } finally {
      setBusy(false);
    }
  }

  const e = finding.evidence;
  return (
    <article
      className={`finding ${finding.status === 'ACCEPTED' ? 'accepted' : finding.status === 'REJECTED' ? 'rejected' : ''}`}
    >
      <div className="row">
        <span className={`pill sev-${finding.severity}`}>severity {finding.severity}</span>
        <span className="pill">confidence {finding.confidence}</span>
        <span className="pill">{finding.category}</span>
        <span className="pill">{finding.subcategory}</span>
        <span className="pill">{finding.status}</span>
      </div>
      <p>
        <strong>{finding.description}</strong>
      </p>
      <p className="note">
        {finding.location
          ? `${finding.location.kind.replace('_', ' ').toLowerCase()}: ${finding.location.label} · `
          : ''}
        source {e.sourceName} · lines {e.lineStart}
        {e.lineEnd !== e.lineStart ? `–${e.lineEnd}` : ''}
        {finding.occurrenceCount > 1 ? ` · ${finding.occurrenceCount} occurrences` : ''}
        {finding.caseId === null ? ' · unassociated (no unit identified)' : ''}
      </p>
      <details>
        <summary>Evidence</summary>
        <pre className="evidence">{e.excerpt}</pre>
        <p className="note">
          raw log sha256 {e.contentSha256}; evidence reference {e.id}
        </p>
        {finding.limitations.length > 0 && (
          <>
            <strong>What this does not establish</strong>
            <ul>
              {finding.limitations.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
          </>
        )}
      </details>
      <div className="row">
        <button disabled={busy || finding.status === 'ACCEPTED'} onClick={() => decide('ACCEPTED')}>
          Accept
        </button>
        <button disabled={busy || finding.status === 'REJECTED'} onClick={() => decide('REJECTED')}>
          Reject
        </button>
        {error && <span className="error">{error}</span>}
      </div>
    </article>
  );
}
