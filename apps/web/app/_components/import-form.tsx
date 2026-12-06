'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { ImportBatchDto, ImportErrorDto } from '@sdris/evidence';

type Mode = 'zip' | 'files' | 'text';

export function ImportForm() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>('text');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const form = new FormData(event.currentTarget);
      const body = new FormData();
      for (const key of ['label', 'serialNumber', 'partNumber'] as const) {
        const value = String(form.get(key) ?? '').trim();
        if (value !== '') body.set(key, value);
      }
      let path = '/backend/imports/text';
      if (mode === 'text') {
        // A file part keeps the pasted bytes exactly; a plain form field would have its line breaks normalised.
        body.set('text', new Blob([String(form.get('text') ?? '')]), 'text');
      } else if (mode === 'files') {
        path = '/backend/imports/files';
        for (const file of form.getAll('files'))
          if (file instanceof File && file.size > 0) body.append('files', file);
      } else {
        path = '/backend/imports/zip';
        const file = form.get('archive');
        if (file instanceof File && file.size > 0) body.set('archive', file);
      }
      const response = await fetch(path, { method: 'POST', body });
      if (!response.ok) {
        const problem = (await response.json().catch(() => null)) as ImportErrorDto | null;
        setError(
          problem
            ? `${problem.code}: ${problem.message}`
            : `The import failed (${response.status}).`,
        );
        return;
      }
      const batch = (await response.json()) as ImportBatchDto;
      router.push(`/batches/${batch.id}`);
    } catch {
      setError('The API could not be reached. Is it running?');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="tabs" role="group" aria-label="Input method">
        {(
          [
            ['text', 'Paste text'],
            ['files', 'Multiple files'],
            ['zip', 'ZIP upload'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === 'text' && (
        <fieldset>
          <legend>Raw text</legend>
          <label htmlFor="text">Paste dmesg, SEL or test-summary text</label>
          <textarea
            id="text"
            name="text"
            required
            placeholder="[ 5120.33] EDAC MC0: 1 CE memory read error ..."
          />
        </fieldset>
      )}
      {mode === 'files' && (
        <fieldset>
          <legend>Multiple files (one batch)</legend>
          <label htmlFor="files">Text / log files</label>
          <input
            id="files"
            name="files"
            type="file"
            multiple
            required
            accept=".txt,.log,.out,.sel,.dmesg,.csv,.json,.md,.cfg,.conf,.xml,.yaml,.yml"
          />
        </fieldset>
      )}
      {mode === 'zip' && (
        <fieldset>
          <legend>ZIP (one server log collection)</legend>
          <label htmlFor="archive">ZIP archive</label>
          <input id="archive" name="archive" type="file" required accept=".zip,application/zip" />
        </fieldset>
      )}

      <fieldset>
        <legend>Optional details</legend>
        <label htmlFor="label">Label</label>
        <input id="label" name="label" type="text" maxLength={128} />
        <label htmlFor="serialNumber">Serial number (unverified)</label>
        <input id="serialNumber" name="serialNumber" type="text" maxLength={128} />
        <label htmlFor="partNumber">Part number (unverified)</label>
        <input id="partNumber" name="partNumber" type="text" maxLength={128} />
      </fieldset>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy}>
        {busy ? 'Importing…' : 'Import and analyse'}
      </button>
    </form>
  );
}
