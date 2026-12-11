/**
 * A conservative hardware-topic lexicon. It lets the validator notice a claim about one kind of hardware that cites evidence
 * about another (a fan claim citing a memory error). It is NOT a semantic check: a claim with no listed term, or a wrong claim
 * about the right topic, passes. Every record states that semantic support is not verified.
 */
export type ComponentGroup =
  | 'MEMORY'
  | 'STORAGE'
  | 'POWER'
  | 'FAN'
  | 'THERMAL'
  | 'NETWORK'
  | 'PCIE'
  | 'CPU'
  | 'FIRMWARE'
  | 'BOARD';

const GROUPS: readonly (readonly [ComponentGroup, RegExp])[] = [
  ['MEMORY', /\b(?:dimm\w*|memory|ram|ecc|edac|mc\d+)\b/i],
  ['STORAGE', /\b(?:ssd|nvme\w*|disk|drive|hdd|raid|blk_\w+|block|sector|i\/o)\b/i],
  ['POWER', /\b(?:psu|power|supply|voltage|volts?)\b/i],
  ['FAN', /\b(?:fan|fans|cooling|rpm|bearings?)\b/i],
  ['THERMAL', /\b(?:temp|temperature|thermal|overheat\w*|heatsink)\b/i],
  ['NETWORK', /\b(?:nic|ethernet|network|link)\b/i],
  ['PCIE', /\b(?:pcie|pci)\b/i],
  ['CPU', /\b(?:cpu|processor|mce)\b/i],
  ['FIRMWARE', /\b(?:bios|bmc|firmware|ipmi)\b/i],
  ['BOARD', /\b(?:motherboard|board|backplane|riser)\b/i],
];

export function groupsIn(text: string): Set<ComponentGroup> {
  const normalized = text.normalize('NFKC');
  const found = new Set<ComponentGroup>();
  for (const [group, pattern] of GROUPS) if (pattern.test(normalized)) found.add(group);
  return found;
}

/** The evidence groups that can support a model-chosen component class (empty: the class makes no hardware-topic claim). */
export function groupsForClass(componentClass: string): readonly ComponentGroup[] {
  switch (componentClass) {
    case 'MEMORY':
      return ['MEMORY'];
    case 'STORAGE':
      return ['STORAGE'];
    case 'PCIE':
      return ['PCIE'];
    case 'NETWORK':
      return ['NETWORK'];
    case 'POWER':
      return ['POWER'];
    case 'CPU':
      return ['CPU'];
    case 'FIRMWARE':
      return ['FIRMWARE'];
    case 'THERMAL':
      return ['THERMAL', 'FAN'];
    default:
      return [];
  }
}
