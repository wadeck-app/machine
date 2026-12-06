// The GENERIC form of a read-only request (user rule 2026-12-05: for a read-only command be generic, never one signature per variant of the same read). Pure,
// no I/O; copied byte for byte into machine-webcrypto (a test keeps the copies identical).
//
// Given a command that `classifyReadOnly` recognises, it proposes a typed template where the values the table of readOnly.ts reads as a name or a number
// become placeholders of the EXISTING types (`name`, `int`): `systemctl status foo` -> `systemctl status <unit:name(dot)>`. Everything else stays a fixed
// word: the command, its sub-command, its options, its paths (no path type exists yet). It only PROPOSES: the owner still signs it (hard rule 4), and can
// sign the exact command instead.
//
// Safety, in this order:
//   1. only a command the classifier recognises (the same whitelist, shell by shell);
//   2. only the value slots the table already reads as a word or a number; each value must pass the type (a value the type refuses stays fixed);
//   3. the text must parse as a template, match the command it came from, and every accepted preview line must still be read-only. Otherwise: no proposal.
// The one difference the types have with the classifier: `name` may start with `_`, which the classifier's word may not. That value is still a plain
// word of the same fixed command, and the signed template is what decides, not the classifier.

import { classifyReadOnly, READ_ONLY_COMMANDS, type ReadOnlyRule } from './readOnly.js';
import { matchTemplate, parseTemplate, templateExamples } from './template.js';
import { canonicalType, checkValue, describeType, parseTypeSpec, TemplateError, type Platform } from './typedParams.js';

export interface GenericParam {
  label: string;
  /** The canonical type text, as written in the template and signed. */
  type: string;
  /** What the type accepts, in words. */
  accepts: string;
}

export interface GenericProposal {
  /** The typed entry text to sign. */
  template: string;
  paramTypes: GenericParam[];
  /** Command lines the template accepts, checked by the validator of the target. */
  sampleAccepted: string[];
  /** Command lines the template refuses. */
  sampleRefused: string[];
}

const INT_TYPE = 'int(0,99999)';
const NAME_TYPE = 'name';
const DOT_TYPE = 'name(dot)';
/** A refused preview longer than this is not shown (the 65 characters name of the type samples is noise). */
const REFUSED_PREVIEW_MAX = 60;

/** A value slot: the label and the type it would carry. */
interface Slot {
  label: string;
  type: string;
}

/** The label and the name type of the words that follow the lead, by command (default: a plain name). */
const POSITIONAL: Readonly<Record<string, Slot>> = {
  systemctl: { label: 'unit', type: DOT_TYPE },
  loginctl: { label: 'id', type: NAME_TYPE },
  ethtool: { label: 'iface', type: DOT_TYPE },
  command: { label: 'tool', type: NAME_TYPE },
  pgrep: { label: 'process', type: NAME_TYPE },
  id: { label: 'user', type: NAME_TYPE },
  orch: { label: 'job', type: NAME_TYPE },
};

/** The options whose word value is a name of a unit, a user or a process (the other word options, -o -t --state, are choices: kept fixed). */
function wordFlagSlot(rule: ReadOnlyRule, flag: string): Slot | undefined {
  switch (flag) {
    case '-u':
      return rule.name === 'journalctl' || rule.name === 'systemctl' ? { label: 'unit', type: DOT_TYPE } : { label: 'user', type: NAME_TYPE };
    case '--unit':
      return { label: 'unit', type: DOT_TYPE };
    case '-C':
      return { label: 'process', type: NAME_TYPE };
    case '-Name':
      return { label: rule.name === 'Get-Service' ? 'service' : 'process', type: NAME_TYPE };
    default:
      return undefined;
  }
}

function valueSlot(rule: ReadOnlyRule, flag: string, kind: string): Slot | undefined {
  if (kind === 'int') {
    return { label: rule.name === 'ps' && flag === '-p' ? 'pid' : 'n', type: INT_TYPE };
  }
  return kind === 'word' ? wordFlagSlot(rule, flag) : undefined;
}

/** For each word after the command name: its slot and the fixed prefix of an `--option=value` word, or undefined (the word stays fixed). */
function slotsOf(rule: ReadOnlyRule, args: readonly string[]): Array<{ slot: Slot; prefix: string } | undefined> {
  const flags = rule.flags ?? {};
  const out: Array<{ slot: Slot; prefix: string } | undefined> = args.map(() => undefined);
  const positionals: number[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i] as string;
    const exact = Object.hasOwn(flags, word) ? (flags[word] as string) : undefined;
    if (exact !== undefined) {
      if (exact !== 'none') {
        const slot = valueSlot(rule, word, exact);
        if (slot !== undefined) {
          out[i + 1] = { slot, prefix: '' };
        }
        i++;
      }
      continue;
    }
    if (word.startsWith('-')) {
      const eq = word.indexOf('=');
      const name = eq > 0 ? word.slice(0, eq) : '';
      const kind = Object.hasOwn(flags, name) ? (flags[name] as string) : undefined;
      const slot = kind === undefined ? undefined : valueSlot(rule, name, kind);
      if (slot !== undefined) {
        out[i] = { slot, prefix: `${name}=` };
      }
      continue;
    }
    positionals.push(i);
  }
  // The longest sub-command first, like the classifier (`ip addr show` before `ip addr`): what follows it is the positional values.
  for (const lead of [...rule.leads].sort((a, b) => b.length - a.length)) {
    if (lead.length > positionals.length || !lead.every((w, k) => args[positionals[k] as number] === w)) {
      continue;
    }
    if (rule.rest?.kind === 'word') {
      for (const at of positionals.slice(lead.length)) {
        out[at] = { slot: POSITIONAL[rule.name] ?? { label: 'name', type: NAME_TYPE }, prefix: '' };
      }
    }
    break;
  }
  return out;
}

const platformOf = (shell: string): Platform => (shell === 'cmd' || shell === 'ps' ? 'windows' : 'posix');

/**
 * The generic typed template of a read-only command, with what it accepts and refuses, or undefined: the command is not recognised as read-only, it has
 * no value that a type can stand for (a path, a fixed option), or the template would not be one a policy can hold. Any input, of any type, is no proposal.
 */
export function proposeGenericEntry(shell: string, command: string): GenericProposal | undefined {
  if (typeof shell !== 'string' || typeof command !== 'string' || !classifyReadOnly(shell, command).readOnly) {
    return undefined;
  }
  const words = command.split(' ');
  const rule = READ_ONLY_COMMANDS.find((r) => r.name === words[0] && r.shells.includes(shell));
  if (rule === undefined) {
    return undefined;
  }
  const platform = platformOf(shell);
  const args = words.slice(1);
  const seen = new Map<string, number>();
  const params: GenericParam[] = [];
  const slots = slotsOf(rule, args);
  const tokens = args.map((word, i) => {
    const found = slots[i];
    if (found === undefined) {
      return word;
    }
    const value = word.slice(found.prefix.length);
    const spec = parseTypeSpec(found.slot.type);
    // A value the type refuses stays a fixed word of the template.
    if (!checkValue(spec, value, platform).ok) {
      return word;
    }
    const count = (seen.get(found.slot.label) ?? 0) + 1;
    seen.set(found.slot.label, count);
    const label = count === 1 ? found.slot.label : `${found.slot.label}${count}`;
    params.push({ label, type: canonicalType(spec), accepts: describeType(spec) });
    return `${found.prefix}<${label}:${found.slot.type}>`;
  });
  if (params.length === 0) {
    return undefined;
  }
  const text = [rule.name, ...tokens].join(' ');
  try {
    const parsed = parseTemplate(text, shell as 'sh' | 'bash' | 'cmd' | 'ps');
    if (!matchTemplate(parsed, command, platform).ok) {
      return undefined;
    }
    const examples = templateExamples(parsed, platform);
    // The template must never offer a line the classifier would not recognise.
    if (examples.accepted.length === 0 || !examples.accepted.every((line) => classifyReadOnly(shell, line).readOnly)) {
      return undefined;
    }
    return { template: text, paramTypes: params, sampleAccepted: examples.accepted, sampleRefused: examples.refused.filter((line) => line.length <= REFUSED_PREVIEW_MAX) };
  } catch (e) {
    if (e instanceof TemplateError) {
      return undefined;
    }
    throw e;
  }
}
