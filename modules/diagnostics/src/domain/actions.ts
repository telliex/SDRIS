import { deepFreeze } from './freeze';

/**
 * The approved diagnostic action catalog: the trust boundary for recommended checks.
 *
 * SDRIS owns every part of an action that a person reads or relies on: the identifier, the label, the purpose and the
 * safety classification. The model can only SELECT an identifier (and an optional evidence label as its target). Whatever the
 * model writes as a rationale is kept apart, marked untrusted, and is never copied into an approved action. No action is
 * executed by this module or by anything in it; an engineer decides whether and how to carry one out.
 *
 * `READ_ONLY` classifies the ACTION and is assigned here. It is never an attribute that model text can acquire.
 */
export interface ApprovedAction {
  readonly id: string;
  readonly safety: 'READ_ONLY';
  /** Canonical, application-owned label. */
  readonly summary: string;
  /** Canonical, application-owned statement of what the action is for. */
  readonly purpose: string;
  /** NONE: no target allowed. EVIDENCE_LABEL: an optional label that must occur as a whole token in the evidence (for example `nvme0`). */
  readonly targetKind: 'NONE' | 'EVIDENCE_LABEL';
}

export const ACTION_CATALOG = deepFreeze([
  {
    id: 'INSPECT_BMC_SEL',
    safety: 'READ_ONLY',
    summary: 'Read the BMC System Event Log records (read-only).',
    purpose: 'Show which hardware events the BMC recorded and when.',
    targetKind: 'NONE',
  },
  {
    id: 'INSPECT_KERNEL_LOG',
    safety: 'READ_ONLY',
    summary: 'Read the operating-system kernel log (read-only).',
    purpose: 'Show what the operating system reported around the events.',
    targetKind: 'NONE',
  },
  {
    id: 'READ_NVME_IDENTIFY',
    safety: 'READ_ONLY',
    summary: 'Read NVMe controller and namespace identification data (read-only).',
    purpose: 'Show how the NVMe device identifies itself, without changing it.',
    targetKind: 'EVIDENCE_LABEL',
  },
  {
    id: 'READ_NVME_SMART_LOG',
    safety: 'READ_ONLY',
    summary: 'Read the NVMe SMART / health information log (read-only).',
    purpose: 'Show the NVMe device health counters, without changing it.',
    targetKind: 'EVIDENCE_LABEL',
  },
  {
    id: 'INSPECT_PCIE_ENUMERATION',
    safety: 'READ_ONLY',
    summary: 'List PCIe devices and link status (read-only).',
    purpose: 'Show which PCIe devices are present and how their links trained.',
    targetKind: 'NONE',
  },
  {
    id: 'READ_SYSTEM_INVENTORY',
    safety: 'READ_ONLY',
    summary: 'Read the system hardware inventory (read-only).',
    purpose: 'Show which hardware the system reports having.',
    targetKind: 'NONE',
  },
  {
    id: 'COMPARE_TEST_RESULTS',
    safety: 'READ_ONLY',
    summary: 'Compare the recorded test results across runs (no command).',
    purpose: 'Show whether the recorded test results agree across runs.',
    targetKind: 'NONE',
  },
  {
    id: 'REVIEW_LOG_LINES',
    safety: 'READ_ONLY',
    summary: 'Review the cited log lines again (no command).',
    purpose: 'Re-read the cited log lines for context.',
    targetKind: 'NONE',
  },
  {
    id: 'REQUEST_ADDITIONAL_LOGS',
    safety: 'READ_ONLY',
    summary: 'Ask an engineer to collect additional logs (no command).',
    purpose: 'Ask for more evidence before drawing conclusions.',
    targetKind: 'NONE',
  },
] as const satisfies readonly ApprovedAction[]);

export type ActionId = (typeof ACTION_CATALOG)[number]['id'];
export const ACTION_IDS: readonly string[] = ACTION_CATALOG.map((a) => a.id);

export const actionById = (id: string): ApprovedAction | undefined =>
  ACTION_CATALOG.find((a) => a.id === id);

/** A target is a short evidence label, never a flag or a path with options. */
export const TARGET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_./#:-]{0,59}$/;
