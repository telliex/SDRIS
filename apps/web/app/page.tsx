import Link from 'next/link';

export default function Home() {
  return (
    <>
      <h1>SDRIS</h1>
      <p>
        Server Diagnostic &amp; Repair Intelligence System — evidence-grounded, human-governed
        diagnostic support.
      </p>
      <p>
        MVP v1: import server logs (ZIP, several files or pasted text), review the parsed results
        and the finding drafts, and inspect the original evidence behind each one.
      </p>
      <p>
        <Link href="/import">Import logs →</Link> · <Link href="/batches">Import history →</Link>
      </p>
      <p className="note">
        Findings are drafts derived from the log text by deterministic rules. They are not diagnoses
        and not official test results; an engineer decides what to accept.
      </p>
    </>
  );
}
