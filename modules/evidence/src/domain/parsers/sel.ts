import type { LineRule } from './rule-engine';
import type { FindingLocation } from '../types';

/**
 * ipmitool `sel list` / `sel elist` rows: `id | date | time | sensor | event | direction`. A row is recognised by its
 * shape (id, date, time, sensor, event); the sensor number in the sensor field is not a component identity.
 */
export interface SelRow {
  readonly id: string;
  readonly date: string;
  readonly time: string;
  readonly sensor: string;
  readonly event: string;
  readonly direction: string;
}

const DATE =
  /^(?:\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2}|Pre-Init|Pre-init Timestamp|\d{4}\/\d{2}\/\d{2})/i;
const TIME = /^(?:\d{2}:\d{2}:\d{2}|\|?\s*Pre-Init.*)$/i;

export function parseSelRow(line: string): SelRow | null {
  if (line.length > 1000 || !line.includes('|')) return null;
  const fields = line.split('|').map((f) => f.trim());
  if (fields.length < 5) return null;
  const [id, date, time, sensor, event, direction] = fields;
  if (!id || !/^[0-9a-f]{1,8}$/i.test(id)) return null;
  if (!date || !DATE.test(date) || !time || !(TIME.test(time) || /^\d{2}:\d{2}:\d{2}/.test(time)))
    return null;
  if (!sensor || !event) return null;
  return { id, date, time, sensor, event, direction: direction ?? '' };
}

const DIMM_LABEL = /\b((?:P\d+-)?(?:CPU\d+_)?DIMM[_-]?[A-Z]?\d+[A-Z]?\d*)\b/i;
const slotLabel = (row: string): FindingLocation | null => {
  const label = DIMM_LABEL.exec(row)?.[1];
  return label ? { kind: 'SLOT_LABEL', label: label.toUpperCase() } : null;
};

const FRB_NOTE =
  'FRB2 / watchdog events do not by themselves prove a motherboard or CPU failure; they record that a boot watchdog expired.';

/**
 * Rules over the combined text `sensor | event` of an asserted SEL row. Deasserted rows never produce findings.
 */
export const SEL_RULES: readonly LineRule[] = [
  {
    id: 'sel.memory.uncorrectable',
    origin: 'SEL',
    pattern: /uncorrectable|multi-?bit|parity/i,
    also: /memory|dimm|ecc/i,
    category: 'MEMORY',
    subcategory: 'ECC_UNCORRECTABLE',
    severity: 'CRITICAL',
    confidence: 'HIGH',
    describe: () => 'BMC SEL records an uncorrectable memory (ECC) error',
    location: (line) => slotLabel(line),
    limitations: [
      'The SEL names a slot label at most; it does not identify a physical DIMM by serial number.',
    ],
  },
  {
    id: 'sel.memory.correctable',
    origin: 'SEL',
    pattern: /correctable/i,
    not: /uncorrectable/i,
    also: /memory|dimm|ecc/i,
    category: 'MEMORY',
    subcategory: 'ECC_CORRECTABLE',
    severity: 'MINOR',
    escalateAt: { count: 10, severity: 'MAJOR' },
    confidence: 'HIGH',
    describe: () => 'BMC SEL records a correctable memory (ECC) error',
    location: (line) => slotLabel(line),
    limitations: [
      'Correctable errors are corrected by hardware; repetition raises concern but does not prove a defective DIMM.',
      'A missing DIMM serial number does not establish a DIMM failure.',
    ],
  },
  {
    id: 'sel.memory.training',
    origin: 'SEL',
    pattern:
      /training|mrc|memory (?:initialization|init)|memory test|mem(?:ory)? (?:failure|fail)/i,
    also: /memory|dimm|mrc/i,
    not: /correctable/i,
    category: 'MEMORY',
    subcategory: 'MEMORY_TRAINING_FAILURE',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: () => 'BMC SEL records a memory training / initialization failure',
    location: (line) => slotLabel(line),
    limitations: [
      'A training failure can come from a DIMM, a slot, a CPU memory controller or a configuration; the SEL does not say which.',
    ],
  },
  {
    id: 'sel.processor.fault',
    origin: 'SEL',
    pattern:
      /ierr|thermal trip|machine check|\bmca\b|processor (?:failure|disabled)|uncorrectable machine/i,
    also: /processor|cpu/i,
    category: 'CPU',
    subcategory: 'CPU_FAULT_EVENT',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: () => 'BMC SEL records a processor fault event (IERR, thermal trip or machine check)',
    limitations: ['The event names a processor sensor; it does not isolate a defective part.'],
  },
  {
    id: 'sel.frb-watchdog',
    origin: 'SEL',
    pattern: /frb[23]?\b|watchdog/i,
    category: 'OTHER',
    subcategory: 'BOOT_WATCHDOG',
    severity: 'MINOR',
    confidence: 'LOW',
    describe: () => 'BMC SEL records an FRB / watchdog event',
    limitations: [FRB_NOTE],
  },
  {
    id: 'sel.power-supply',
    origin: 'SEL',
    pattern:
      /failure|predictive|ac lost|input lost|lost or out-of-range|configuration error|fault/i,
    also: /power supply|psu|\bps\d/i,
    category: 'POWER',
    subcategory: 'PSU_FAULT_EVENT',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: () => 'BMC SEL records a power-supply fault or input-loss event',
    limitations: [
      'Whether a unit failed or lost its input (for example a cord or PDU) is not established by the event alone.',
    ],
  },
  {
    id: 'sel.drive',
    origin: 'SEL',
    pattern: /fault|fail|predictive|critical|rebuild/i,
    also: /drive slot|drive|disk|nvme|storage/i,
    category: 'STORAGE',
    subcategory: 'DRIVE_FAULT_EVENT',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: () => 'BMC SEL records a drive-slot fault or predictive-failure event',
    limitations: ['A slot or bay event does not identify the physical drive by serial number.'],
  },
  {
    id: 'sel.pcie',
    origin: 'SEL',
    pattern:
      /perr|serr|parity|bus (?:uncorrectable|fatal|error)|pci(?:e)? (?:uncorrectable|fatal|error)|fatal error/i,
    also: /pci|critical interrupt|bus/i,
    category: 'NETWORK_PCIE',
    subcategory: 'PCIE_ERROR_EVENT',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: () => 'BMC SEL records a PCI/PCIe error event',
    limitations: ['The event does not identify the failing device or slot.'],
  },
];
