import type { LineRule } from './rule-engine';
import type { FindingLocation } from '../types';

const NOT_IDENTITY =
  'The OS device or interface name is a logical name, not a stable physical component identity.';
const DIMM_LABEL = /\b((?:P\d+-)?(?:CPU\d+_)?DIMM[_-]?[A-Z]?\d+[A-Z]?\d*)\b/i;

const slot = (line: string): FindingLocation | null => {
  const label = DIMM_LABEL.exec(line)?.[1];
  return label ? { kind: 'SLOT_LABEL', label: label.toUpperCase() } : null;
};
const logicalDevice = (device: string | undefined): FindingLocation | null =>
  device ? { kind: 'LOGICAL_DEVICE', label: device } : null;
const pciAddress = (line: string): FindingLocation | null => {
  const address = /\b([0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.\d)\b/i.exec(line)?.[1];
  return address ? { kind: 'PCI_ADDRESS', label: address.toLowerCase() } : null;
};

/** Linux kernel log (dmesg or syslog `kernel:` lines). Rules are matched per line; see {@link FindingCollector}. */
export const DMESG_RULES: readonly LineRule[] = [
  {
    id: 'dmesg.edac.ue',
    origin: 'DMESG',
    pattern: /EDAC\s+MC\d+:\s*(\d+)\s+UE\b/,
    category: 'MEMORY',
    subcategory: 'ECC_UNCORRECTABLE',
    severity: 'CRITICAL',
    confidence: 'HIGH',
    describe: () => 'Kernel EDAC reports an uncorrectable memory (ECC) error',
    location: (line) => slot(line),
    limitations: [
      'The memory controller reports a channel/slot position or a label, which does not by itself identify the failing DIMM.',
    ],
  },
  {
    id: 'dmesg.edac.ce',
    origin: 'DMESG',
    pattern: /EDAC\s+MC\d+:\s*(\d+)\s+CE\b/,
    category: 'MEMORY',
    subcategory: 'ECC_CORRECTABLE',
    severity: 'MINOR',
    escalateAt: { count: 10, severity: 'MAJOR' },
    confidence: 'HIGH',
    describe: () => 'Kernel EDAC reports a correctable memory (ECC) error',
    location: (line) => slot(line),
    limitations: [
      'Correctable errors are corrected by hardware; repetition raises concern but does not prove a defective DIMM.',
      'A missing or unreadable DIMM serial number in the log does not establish a DIMM failure.',
    ],
  },
  {
    id: 'dmesg.mce',
    origin: 'DMESG',
    pattern: /mce:.*\[Hardware Error\]|Machine Check Exception|Machine check events logged/i,
    category: 'CPU',
    subcategory: 'MACHINE_CHECK',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: () => 'Kernel logged a machine-check (hardware error) event',
    location: (line) => {
      const cpu = /\bCPU\s+(\d+)\b/i.exec(line)?.[1];
      return cpu ? { kind: 'CPU_INDEX', label: `CPU ${cpu}` } : null;
    },
    limitations: [
      'A machine check can originate in the CPU, cache or memory; decode the MCE bank before attributing it to a component.',
    ],
  },
  {
    id: 'dmesg.soft-lockup',
    origin: 'DMESG',
    pattern: /soft lockup - CPU#(\d+)/i,
    category: 'CPU',
    subcategory: 'SOFT_LOCKUP',
    severity: 'MAJOR',
    confidence: 'LOW',
    describe: (_line, m) => `Kernel reports a soft lockup on CPU#${m[1] ?? '?'}`,
    location: (_line, m) => (m[1] ? { kind: 'CPU_INDEX', label: `CPU ${m[1]}` } : null),
    limitations: [
      'A soft lockup is frequently software or load related and is weak evidence of a CPU fault.',
    ],
  },
  {
    id: 'dmesg.thermal-throttle',
    origin: 'DMESG',
    pattern: /(Core|Package) temperature above threshold|cpu clock throttled/i,
    category: 'CPU',
    subcategory: 'THERMAL_THROTTLE',
    severity: 'MINOR',
    confidence: 'MEDIUM',
    describe: () => 'Kernel reports CPU temperature above threshold / clock throttling',
    limitations: ['Cooling, airflow and load context are not part of this log line.'],
  },
  {
    id: 'dmesg.nvme.controller',
    origin: 'DMESG',
    pattern:
      /\bnvme\s+(nvme\d+):.*(timeout|controller is down|not ready|resetting controller|Removing after probe failure|Abort status)/i,
    category: 'STORAGE',
    subcategory: 'NVME_CONTROLLER_ERROR',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: (_line, m) => `NVMe controller ${m[1] ?? ''} reported a timeout, reset or failure`,
    location: (_line, m) => logicalDevice(m[1]),
    limitations: [
      NOT_IDENTITY,
      'A timeout can come from the drive, the PCIe link or the driver stack.',
    ],
  },
  {
    id: 'dmesg.block.io-error',
    origin: 'DMESG',
    pattern:
      /(?:blk_update_request: I\/O error|Buffer I\/O error|I\/O error),?.*\bdev\s+((?:nvme\d+n\d+(?:p\d+)?)|(?:sd[a-z]+\d*)|(?:vd[a-z]+\d*))\b/i,
    category: 'STORAGE',
    subcategory: 'BLOCK_IO_ERROR',
    severity: 'MAJOR',
    confidence: 'HIGH',
    describe: (_line, m) => `Kernel reports an I/O error on block device ${m[1] ?? ''}`,
    location: (_line, m) => logicalDevice(m[1]),
    limitations: [
      NOT_IDENTITY,
      'For example /dev/nvme0n1 does not establish which physical SSD is affected.',
    ],
  },
  {
    id: 'dmesg.ata',
    origin: 'DMESG',
    pattern: /\b(ata\d+(?:\.\d+)?):.*(failed command|exception Emask|hard resetting link)/i,
    category: 'STORAGE',
    subcategory: 'ATA_ERROR',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: (_line, m) => `ATA port ${m[1] ?? ''} reported a command failure or link reset`,
    location: (_line, m) => logicalDevice(m[1]),
    limitations: [NOT_IDENTITY],
  },
  {
    id: 'dmesg.pcie.aer.fatal',
    origin: 'DMESG',
    pattern: /AER:\s*Uncorrected \(Fatal\) error/i,
    category: 'NETWORK_PCIE',
    subcategory: 'PCIE_AER_FATAL',
    severity: 'CRITICAL',
    confidence: 'MEDIUM',
    describe: () => 'PCIe Advanced Error Reporting: uncorrected (fatal) error',
    location: (line) => pciAddress(line),
    limitations: [
      'The PCI address is a bus location; the device behind it is not identified by this line.',
    ],
  },
  {
    id: 'dmesg.pcie.aer.nonfatal',
    origin: 'DMESG',
    pattern: /AER:\s*Uncorrected \(Non-Fatal\) error/i,
    category: 'NETWORK_PCIE',
    subcategory: 'PCIE_AER_UNCORRECTED',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: () => 'PCIe Advanced Error Reporting: uncorrected (non-fatal) error',
    location: (line) => pciAddress(line),
    limitations: [
      'The PCI address is a bus location; the device behind it is not identified by this line.',
    ],
  },
  {
    id: 'dmesg.pcie.aer.corrected',
    origin: 'DMESG',
    pattern: /AER:\s*(?:Corrected error|Multiple Corrected)/i,
    category: 'NETWORK_PCIE',
    subcategory: 'PCIE_AER_CORRECTED',
    severity: 'MINOR',
    escalateAt: { count: 20, severity: 'MAJOR' },
    confidence: 'MEDIUM',
    describe: () => 'PCIe Advanced Error Reporting: corrected error',
    location: (line) => pciAddress(line),
    limitations: [
      'Corrected PCIe errors can be a marginal link, a slot or an endpoint; the line does not say which.',
    ],
  },
  {
    id: 'dmesg.netdev.watchdog',
    origin: 'DMESG',
    pattern: /NETDEV WATCHDOG:\s*(\S+)\s*\((\w+)\):\s*transmit queue \d+ timed out/i,
    category: 'NETWORK_PCIE',
    subcategory: 'NIC_TX_TIMEOUT',
    severity: 'MAJOR',
    confidence: 'MEDIUM',
    describe: (_line, m) =>
      `Network interface ${m[1] ?? ''} (${m[2] ?? ''}) transmit queue timed out`,
    location: (_line, m) => (m[1] ? { kind: 'OS_INTERFACE', label: m[1] } : null),
    limitations: ['An interface name such as eth0 is a logical name, not a physical NIC identity.'],
  },
  {
    id: 'dmesg.nic.link-down',
    origin: 'DMESG',
    pattern: /(\S+):\s*(?:NIC )?Link is Down/i,
    category: 'NETWORK_PCIE',
    subcategory: 'NIC_LINK_DOWN',
    severity: 'MINOR',
    confidence: 'LOW',
    describe: (_line, m) => `Network interface ${m[1] ?? ''} reports link down`,
    location: (_line, m) => (m[1] ? { kind: 'OS_INTERFACE', label: m[1] } : null),
    limitations: [
      'A link-down message can be a cable, a switch, an administrative action or the NIC.',
    ],
  },
  {
    id: 'dmesg.psu',
    origin: 'DMESG',
    pattern: /power supply.*(fail|fault|lost|critical|degraded)/i,
    category: 'POWER',
    subcategory: 'PSU_EVENT',
    severity: 'MAJOR',
    confidence: 'LOW',
    describe: () => 'Kernel message mentions a power-supply failure or fault',
    limitations: [
      'Which power supply, and whether it failed or lost input, is not established by this line.',
    ],
  },
];

/** A kernel-log line: `[  12.345678] text` or a syslog line containing ` kernel: `. Used only for detection. */
export const DMESG_LINE = /^\s*\[\s*\d+\.\d+\]|\bkernel:\s/;
