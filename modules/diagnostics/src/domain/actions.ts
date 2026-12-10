/**
 * The explicitly approved diagnostic action catalog. A recommended check is accepted only as one of these identifiers, with
 * at most one target label taken from the evidence. The wording shown to engineers comes from the catalog, never from the
 * model, and no catalog entry changes anything: free text from the model is untrusted advisory prose and is never an action.
 *
 * Membership is a safety classification of the ACTION, not of any command line: nothing here carries command text or flags,
 * and an engineer chooses and runs whatever tool implements the action.
 */
export interface ApprovedAction {
  readonly id: string;
  readonly safety: 'READ_ONLY';
  /** Canonical, application-owned description. */
  readonly summary: string;
  /** NONE: no target allowed. EVIDENCE_LABEL: an optional label that must occur in the cited evidence (for example `nvme0`). */
  readonly targetKind: 'NONE' | 'EVIDENCE_LABEL';
}

export const ACTION_CATALOG = [
  {
    id: 'INSPECT_BMC_SEL',
    safety: 'READ_ONLY',
    summary: 'Read the BMC System Event Log records (read-only).',
    targetKind: 'NONE',
  },
  {
    id: 'INSPECT_KERNEL_LOG',
    safety: 'READ_ONLY',
    summary: 'Read the operating-system kernel log (read-only).',
    targetKind: 'NONE',
  },
  {
    id: 'READ_NVME_IDENTIFY',
    safety: 'READ_ONLY',
    summary: 'Read NVMe controller and namespace identification data (read-only).',
    targetKind: 'EVIDENCE_LABEL',
  },
  {
    id: 'READ_NVME_SMART_LOG',
    safety: 'READ_ONLY',
    summary: 'Read the NVMe SMART / health information log (read-only).',
    targetKind: 'EVIDENCE_LABEL',
  },
  {
    id: 'INSPECT_PCIE_ENUMERATION',
    safety: 'READ_ONLY',
    summary: 'List PCIe devices and link status (read-only).',
    targetKind: 'NONE',
  },
  {
    id: 'READ_SYSTEM_INVENTORY',
    safety: 'READ_ONLY',
    summary: 'Read the system hardware inventory (read-only).',
    targetKind: 'NONE',
  },
  {
    id: 'COMPARE_TEST_RESULTS',
    safety: 'READ_ONLY',
    summary: 'Compare the recorded test results across runs (no command).',
    targetKind: 'NONE',
  },
  {
    id: 'REVIEW_LOG_LINES',
    safety: 'READ_ONLY',
    summary: 'Review the cited log lines again (no command).',
    targetKind: 'NONE',
  },
  {
    id: 'REQUEST_ADDITIONAL_LOGS',
    safety: 'READ_ONLY',
    summary: 'Ask an engineer to collect additional logs (no command).',
    targetKind: 'NONE',
  },
] as const satisfies readonly ApprovedAction[];

export type ActionId = (typeof ACTION_CATALOG)[number]['id'];
export const ACTION_IDS: readonly string[] = ACTION_CATALOG.map((a) => a.id);

export const actionById = (id: string): ApprovedAction | undefined =>
  ACTION_CATALOG.find((a) => a.id === id);

/** A target is a short evidence label, never a flag or a path with options. */
export const TARGET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_./#:-]{0,59}$/;
