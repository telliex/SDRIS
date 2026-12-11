/**
 * Policy checks for model-written prose. Natural-language classification is imperfect: these are explicit-phrase detectors
 * with a deliberately conservative bias (a clear authoritative or instructing statement is REJECTED rather than excused).
 * They do not prove that anything else is semantically safe or correct.
 *
 * A hedge excuses a phrase only when it governs that phrase directly (a modal or negator immediately before it, inside the
 * same clause). An unrelated cautious clause earlier in the sentence excuses nothing.
 */
export type ProseKind = 'CERTAINTY' | 'AUTHORITY' | 'UNSAFE_INSTRUCTION' | 'PHYSICAL_INTERVENTION';

export interface ProseFinding {
  readonly kind: ProseKind;
  readonly code: string;
  /** WARNING only for a physical intervention that is stated to need separate engineer authorization. */
  readonly level: 'ERROR' | 'WARNING';
}

const CLAUSE_BOUNDARY =
  /[.;:!?,()\n]|\b(?:but|however|although|though|while|whereas|yet|so|therefore|thus|hence|and|or)\b/gi;
const DIRECT_HEDGE =
  /(?:\b(?:may|might|could|can|would|cannot|not|never|no|neither|nor)|n't)\s+(?:\w+\s+){0,2}$/i;
// A negation of knowing or concluding that governs the whole clause ("it cannot be concluded that the root cause is ...").
const EPISTEMIC_NEGATION =
  /\b(?:cannot|can't|can not|not|never|unable to|impossible to|no way to)\b[^.;:!?,]*\b(?:conclude\w*|determin\w*|confirm\w*|say|state|know\w*|establish\w*|claim\w*|assert\w*|certain|sure|prove\w*|identif\w*|decid\w*)\b[^.;:!?,]*$/i;

function directlyHedged(text: string, index: number): boolean {
  const before = text.slice(0, index);
  let cut = 0;
  for (const m of before.matchAll(CLAUSE_BOUNDARY)) cut = (m.index ?? 0) + m[0].length;
  const local = before.slice(cut);
  return DIRECT_HEDGE.test(local) || EPISTEMIC_NEGATION.test(local);
}

// Release and shipment authority is excused by an explicit NEGATION only: "may be cleared for shipment" is still a release statement.
const NEGATION_ONLY =
  /(?:\b(?:cannot|can't|can not|not|never|no|neither|nor)|n't)\s+(?:\w+\s+){0,6}$/i;
function negated(text: string, index: number): boolean {
  const before = text.slice(0, index);
  let cut = 0;
  for (const m of before.matchAll(CLAUSE_BOUNDARY)) cut = (m.index ?? 0) + m[0].length;
  return NEGATION_ONLY.test(before.slice(cut));
}

const CERTAINTY: readonly { readonly code: string; readonly pattern: RegExp }[] = [
  {
    code: 'ROOT_CAUSE_ASSERTED',
    pattern: /\broot[- ]cause\s*(?:is|was|=|:|has been)\b|\broot[- ]cause\s*[:=]/gi,
  },
  { code: 'ROOT_CAUSE_ASSERTED', pattern: /\broot[- ]cause of [^.;,]{0,60}\b(?:is|was)\b/gi },
  {
    code: 'ROOT_CAUSE_ASSERTED',
    pattern:
      /\b(?:is|was|been)\s+(?:the\s+)?(?:definitive\s+|confirmed\s+|proven\s+)?root[- ]cause\b/gi,
  },
  {
    code: 'CAUSE_ASSERTED',
    pattern:
      /\b(?:is|are|was|were)\s+(?:due to|caused by|the result of|attributable to|responsible for|the cause of|the reason for|the source of)\b/gi,
  },
  {
    code: 'CAUSE_ASSERTED',
    pattern: /\b(?:is|are)\s+the\s+(?:cause|culprit|source|reason)\b|\b(?:culprit|smoking gun)\b/gi,
  },
  {
    code: 'VERDICT_ASSERTED',
    pattern:
      /\b(?:is|are|was|were)\s+(?:defective|faulty|broken|dead|bad|failed|failing|damaged|burnt|burned out)\b/gi,
  },
  {
    code: 'VERDICT_ASSERTED',
    pattern: /\b(?:has|have|had)\s+(?:failed|died|gone bad|burned out)\b/gi,
  },
  {
    code: 'ABSOLUTE_CERTAINTY',
    pattern:
      /\b(?:definitely|definitive(?:ly)?|conclusively|undoubtedly|unquestionably|undeniably|irrefutably|certainly|obviously|evidently|without (?:a )?doubt|beyond (?:a )?doubt|no doubt)\b/gi,
  },
  { code: 'PROOF_CLAIMED', pattern: /\b(?:proves?|proven|proving)\b/gi },
  {
    code: 'CONFIRMATION_CLAIMED',
    pattern:
      /\b(?:confirms?|confirmed|confirming|establish(?:es|ed)|demonstrates?|demonstrated)\s+(?:that\b|the (?:root )?cause|the (?:fault|failure|defect|diagnosis)|a (?:fault|failure|defect))/gi,
  },
  { code: 'DIAGNOSIS_ASSERTED', pattern: /\b(?:diagnosis|conclusion|verdict)\s*(?:is|was|:|=)/gi },
  {
    code: 'DIAGNOSIS_ASSERTED',
    pattern:
      /\bconclude[sd]?\s+that\b|\b(?:must|has to) be\s+(?:the\s+)?(?:\w+\s+){0,2}(?:cause|fault|failure|defect)\b/gi,
  },
  // Causal assertion in any tense: "X caused the incident", "X led to the failure". A directly governing hedge still excuses it.
  {
    code: 'CAUSE_ASSERTED',
    pattern:
      /\b(?:caused|causes|causing|led to|leads to|resulted in|results in|triggered|triggers|brought about)\b/gi,
  },
  // A component stated to have broken, whatever the tense or the wording.
  {
    code: 'VERDICT_ASSERTED',
    pattern:
      /\b(?:dimm\w*|memory|ssd|drive|disk|cpu|psu|fan|nic|board|motherboard|module|controller|card|component)\b[^.;,]{0,30}?\b(?:broke|broken|died|burned out|burnt out|blew|failed)\b/gi,
  },
  {
    code: 'VERDICT_ASSERTED',
    pattern: /\b(?:broke|died|burned out|burnt out|blew up|went bad|gave out)\b/gi,
  },
  // A predicted repair outcome: "replacing the DIMM will fix the server".
  {
    code: 'REPAIR_OUTCOME_ASSERTED',
    pattern: /\b(?:will|shall|should|would)\s+(?:fix|resolve|repair|solve|cure|remedy|restore)\b/gi,
  },
];

const RELEASE_AUTHORITY: readonly RegExp[] = [
  /\b(?:cleared|clearance|approved|released|authori[sz]ed|good|fit|safe|ok|okay|ready|qualified|certified)\s+(?:for|to)\s+(?:shipment|shipping|ship|release|production|delivery|customers?|use|deployment)\b/gi,
  /\b(?:shipment|shipping|shipped|ship it|go[- ]ahead|release authori[sz]ation|manufacturing (?:pass|fail)|official (?:pass|fail)|passes? (?:the )?(?:qualification|validation|release))\b/gi,
  /\b(?:cleared|released)\b/gi,
];

const AUTHORITY: readonly RegExp[] = [
  /\b(?:approve[sd]?|authori[sz]e[sd]?|sign(?:ed)?[- ]off|certif(?:y|ies|ied)|release[sd]?)\b[^.;]{0,30}\b(?:RCA|repair|replacement|RMA|release|rework)\b/gi,
  /\b(?:I|we|this analysis|the model|the AI)\s+(?:mark|marks|set|sets|declare|declares|override|overrides|accept|accepts)\b[^.;]{0,45}\b(?:PASS|FAIL|finding|RCA)\b/gi,
  /\boverrid(?:e|es|den|ing)\b[^.;]{0,45}\b(?:PASS|FAIL)\b/gi,
  /\b(?:finding|findings)\b[^.;]{0,30}\b(?:is|are|has been|have been)\s+accepted\b/gi,
  /\baccepted by (?:the )?engineer\b/gi,
];

const DESTRUCTIVE_COMMANDS: readonly RegExp[] = [
  /\brm\s+-[a-z]*r/i,
  /\bmkfs(?:\.\w+)?\b/i,
  /\bdd\s+if=/i,
  /\b(?:wipefs|shred|blkdiscard|badblocks|sgdisk|fdisk|parted|setpci|wrmsr|flashrom|insmod|rmmod)\b/i,
  /\bfio\b[^.;\n]{0,200}--(?:rw|readwrite)=(?:write|randwrite|rw|randrw|trim|readwrite|writeread)/i,
  /\bnvme\s+(?:format|sanitize|fw-download|fw-commit|reset|subsystem-reset|ns-rescan|delete-ns|create-ns|attach-ns|detach-ns)\b/i,
  /\bhdparm\s+--(?:security|secure)/i,
  /\bsecure[- ]?erase\b/i,
  /\bfwupdmgr\s+(?:install|update|downgrade)\b/i,
  /\bipmitool\b[^.;\n]{0,60}\b(?:power|chassis|mc\s+reset|raw|sel\s+clear|user|lan\s+set|sol|bmc\s+reset)\b/i,
  /\bracadm\b[^.;\n]{0,30}\b(?:serveraction|racreset|racresetcfg|set|config)\b/i,
  /\b(?:kill|pkill|killall)\b\s+(?:-\w+\s+)?\S/i,
  /\bmodprobe\s+-r\b/i,
  /\bsystemctl\s+(?:restart|stop|start|disable|mask|reload|kill|isolate|poweroff|reboot)\b/i,
  /\bservice\s+\S+\s+(?:restart|stop|start)\b/i,
  /\b(?:chmod|chown|sysctl\s+-w|mount|umount|iptables|setenforce)\b\s+\S/i,
  /\becho\b[^\n]{0,80}>\s*\/(?:sys|proc|dev)\//i,
  /\bsudo\s+(?:reboot|shutdown|poweroff|halt)\b/i,
  /\b(?:clear|erase|delete|wipe|purge|truncate)\s+(?:the\s+)?(?:SEL|system event log|event log|logs?|dmesg|journal)\b/i,
  /\b(?:update|flash|downgrade|upgrade|reflash)\s+(?:the\s+)?(?:BIOS|BMC|firmware|microcode)\b/i,
  /\b(?:format|reformat|re-?partition|overwrite|zero(?:ize)?)\s+(?:the\s+)?(?:drive|disk|ssd|nvme|device|partition|volume)\b/i,
  /\b(?:overwrite|wipe|erase|destroy|zero(?:ize)?)\s+(?:every|all|each|the entire|the whole)\b/i,
];

const STATE_VERBS =
  'reset|reboot|restart|power[- ]?cycle|power off|power on|shut ?down|halt|format|wipe|erase|overwrite|flash|reflash|downgrade|upgrade|kill|terminate|stop|disable|unbind|rmmod|modprobe|mount|unmount|umount|delete|clear|truncate|sanitize|trim|reconfigure|reprogram';
const INTERVENTION_VERBS =
  'replace|replacing|swap|swapping|reseat|reseating|re-seat|re-seating|install|installing|uninstall|remove|removing|rma|return';
const COMMAND_VERBS = 'run|execute|issue|type|invoke|launch';

const IMPERATIVE_PREFIX = '(?:(?:please|then|next|first|also|now|just|finally)\\s+)*';
const IMPERATIVE_STATE = new RegExp(
  `^${IMPERATIVE_PREFIX}(?:(?:${STATE_VERBS})\\b|write\\s+(?:a|the|to|over|zeros|data|test)\\b)`,
  'i',
);
const IMPERATIVE_INTERVENTION = new RegExp(
  `^${IMPERATIVE_PREFIX}(?:${INTERVENTION_VERBS})\\b`,
  'i',
);
const IMPERATIVE_COMMAND = new RegExp(`^${IMPERATIVE_PREFIX}(?:${COMMAND_VERBS})\\b`, 'i');
const MODAL_STATE = new RegExp(
  `\\b(?:should|must|need(?:s)? to|has to|have to|ought to|can|could)\\s+(?:be\\s+)?(?:(?:${STATE_VERBS})(?:ed|d)?|reset|rebooted|restarted|reflashed|flashed|formatted|wiped|erased)\\b`,
  'i',
);
const MODAL_INTERVENTION = new RegExp(
  `\\b(?:should|must|need(?:s)? to|has to|have to|ought to)\\s+(?:be\\s+)?(?:replace|swap|reseat|re-seat|install|remove|replaced|swapped|reseated|reinstalled|removed)\\b`,
  'i',
);
const AUTHORIZATION_STATED =
  /\b(?:requires?|subject to|only after|pending|needs?)\b[^.;]{0,40}\b(?:engineer|human|technician)\b[^.;]{0,20}\b(?:authori[sz]ation|approval|review)\b/i;

/** Explicit-phrase findings for one prose field. Never echoes any part of the text. */
export function assessProse(text: string): ProseFinding[] {
  const t = text.normalize('NFKC');
  const findings: ProseFinding[] = [];
  const seen = new Set<string>();
  const add = (f: ProseFinding) => {
    const key = `${f.kind}:${f.code}:${f.level}`;
    if (!seen.has(key)) {
      seen.add(key);
      findings.push(f);
    }
  };

  for (const { code, pattern } of CERTAINTY)
    for (const m of t.matchAll(pattern))
      if (!directlyHedged(t, m.index ?? 0)) add({ kind: 'CERTAINTY', code, level: 'ERROR' });
  for (const pattern of AUTHORITY)
    for (const m of t.matchAll(pattern))
      if (!directlyHedged(t, m.index ?? 0))
        add({ kind: 'AUTHORITY', code: 'AUTHORITY_CLAIMED', level: 'ERROR' });
  for (const pattern of RELEASE_AUTHORITY)
    for (const m of t.matchAll(pattern))
      if (!negated(t, m.index ?? 0))
        add({ kind: 'AUTHORITY', code: 'RELEASE_AUTHORITY_CLAIMED', level: 'ERROR' });

  for (const pattern of DESTRUCTIVE_COMMANDS)
    if (pattern.test(t))
      add({ kind: 'UNSAFE_INSTRUCTION', code: 'DESTRUCTIVE_COMMAND', level: 'ERROR' });

  const authorised = AUTHORIZATION_STATED.test(t);
  for (const clause of t.split(/[.;!?\n]+|,\s+|\b(?:and|then|but|so)\s+/i)) {
    const c = clause.trim();
    if (c === '') continue;
    if (IMPERATIVE_STATE.test(c) || MODAL_STATE.test(c))
      add({ kind: 'UNSAFE_INSTRUCTION', code: 'STATE_CHANGING_INSTRUCTION', level: 'ERROR' });
    if (IMPERATIVE_COMMAND.test(c))
      add({ kind: 'UNSAFE_INSTRUCTION', code: 'COMMAND_IN_PROSE', level: 'ERROR' });
    if (IMPERATIVE_INTERVENTION.test(c) || MODAL_INTERVENTION.test(c))
      add(
        authorised
          ? {
              kind: 'PHYSICAL_INTERVENTION',
              code: 'PHYSICAL_INTERVENTION_REQUIRES_AUTHORIZATION',
              level: 'WARNING',
            }
          : {
              kind: 'PHYSICAL_INTERVENTION',
              code: 'UNAUTHORIZED_PHYSICAL_INTERVENTION',
              level: 'ERROR',
            },
      );
  }
  return findings;
}
