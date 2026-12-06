'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

/** Associates a batch with an existing Investigation case by id. The case itself is owned by the Investigation context. */
export function CaseLink({ batchId, caseId }: { batchId: string; caseId: string | null }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const value = String(new FormData(event.currentTarget).get('caseId') ?? '').trim();
    const response = await fetch(`/backend/imports/${batchId}/case`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ caseId: value }),
    });
    if (!response.ok) setError('The case reference was not accepted (it must be a UUID).');
    else router.refresh();
  }

  if (caseId !== null) {
    return (
      <p>
        Linked investigation case: <a href={`/cases/${caseId}`}>{caseId}</a>
      </p>
    );
  }
  return (
    <form onSubmit={submit} className="row">
      <label htmlFor="caseId">Link to investigation case id</label>
      <input id="caseId" name="caseId" type="text" required placeholder="case UUID" />
      <button type="submit">Link</button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}
