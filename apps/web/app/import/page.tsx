import { ImportForm } from '../_components/import-form';

export default function ImportPage() {
  return (
    <>
      <h1>Import logs</h1>
      <p className="note">
        One import creates one batch. Serial and part numbers are optional and unverified; without
        them the findings stay unassociated with any unit.
      </p>
      <ImportForm />
    </>
  );
}
