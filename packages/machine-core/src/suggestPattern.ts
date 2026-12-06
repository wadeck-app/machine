// The typed template that would cover a command a caller just ran (allow-set-request.md "Caller-proposed pattern", decision 167). Pure, no I/O.
//
// ONE entry point, two sources, in this order:
//   1. `proposeGenericEntry` (the read-only table), unchanged: source `read-only`;
//   2. the volatile scan: every token after the first that is not a flag (or the value after `--opt=`) and that looks like an id or a count becomes a
//      placeholder of an EXISTING type: a canonical uuid -> `uuid`, hex with a digit and a letter -> `hexid(n)`, digits -> `int(0,10^d-1)`, digits
//      then s m h d -> `duration(1,max)`. Never `name`, `enum` or `port` (too wide or ambiguous). A value with no type (date, e-mail, path) stays
//      fixed and is listed in `unmatched` with the reason.
// Safety, as in genericReadOnly.ts: the text must parse, match the command it came from, hold at most 8 placeholders, and the command itself must be
// something an Allow can hold. Otherwise: no suggestion. A suggestion is display data, never a right: the owner still signs (hard rule 4).
//
// Not copied into machine-webcrypto yet: the page does not call it before phase P3 (the copy and its equality test come with it).

import { proposeGenericEntry } from './genericReadOnly.js';
import { SHELLS, type Shell } from './policy.js';
import { unallowableCommand } from './policyEdit.js';
import { matchTemplate, parseTemplate, templateExamples, type Template } from './template.js';
import { canonicalType, checkValue, describeType, INT_LIMIT, DURATION_MAX_SECONDS, parseTypeSpec, TemplateError, type Platform } from './typedParams.js';

export interface PatternParam {
  label: string;
  /** The canonical type text, as written in the template and signed. */
  type: string;
  /** The value this placeholder stands for in the command. */
  sample: string;
  /** What the type accepts, in words. */
  accepts: string;
}

export interface PatternUnmatched {
  /** The word of the command that no type stands for (kept fixed in the template). */
  token: string;
  why: string;
}

export interface PatternSuggestion {
  source: 'read-only' | 'volatile';
  /** The typed entry text. */
  template: string;
  params: PatternParam[];
  unmatched: PatternUnmatched[];
  /** Command lines the template accepts, checked by the validator of the target. */
  accepts: string[];
  /** Command lines the template refuses. */
  refuses: string[];
}

/** A refused preview longer than this is not shown (the same bound as the read-only proposal). */
const REFUSED_PREVIEW_MAX = 60;
const DEFAULT_LABEL: Readonly<Record<string, string>> = { hexid: 'id', uuid: 'id', int: 'n', duration: 'd' };
const UNIT_SECONDS: Readonly<Record<string, number>> = { s: 1, m: 60, h: 3600, d: 86400 };
const LABEL_MAX = 32;
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LABEL_CHARS = `${LETTERS}0123456789_`;

const platformOf = (shell: Shell): Platform => (shell === 'cmd' || shell === 'ps' ? 'windows' : 'posix');
const isShell = (shell: unknown): shell is Shell => typeof shell === 'string' && (SHELLS as readonly string[]).includes(shell);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{6,64}$/;
const NUMBER = /^(0|[1-9][0-9]{0,9})$/;
const DURATION = /^([1-9][0-9]{0,9})([smhd])$/;
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}/;
const DIGITS_ONLY = /^[0-9]+$/;

/** The type text a value looks like, or undefined (the value stays a fixed word). The caller still checks it with `checkValue`. */
function typeOf(value: string): string | undefined {
  if (UUID.test(value)) {
    return 'uuid';
  }
  if (NUMBER.test(value)) {
    return `int(0,${Math.min(10 ** value.length - 1, INT_LIMIT)})`;
  }
  if (HEX.test(value) && /[0-9]/.test(value) && /[a-f]/.test(value)) {
    return `hexid(${value.length})`;
  }
  const duration = DURATION.exec(value);
  if (duration !== null) {
    const unit = UNIT_SECONDS[duration[2] as string] as number;
    return `duration(1,${Math.min((10 ** (duration[1] as string).length - 1) * unit, DURATION_MAX_SECONDS)})`;
  }
  return undefined;
}

/** Why a word that no type stands for is shown to the caller, or undefined when it is an ordinary word (a sub-command, a flag value without digits). */
function unmatchedReason(word: string): string | undefined {
  if (DATE.test(word)) {
    return 'a date: no type stands for it';
  }
  if (word.includes('@')) {
    return 'an e-mail or an address: no type stands for it';
  }
  if (word.includes('/') || word.includes('\\')) {
    return 'a path: the path type is not available yet';
  }
  if (DIGITS_ONLY.test(word)) {
    return `digits that match no type (a number has at most 10 digits and at most ${INT_LIMIT})`;
  }
  return /[0-9]/.test(word) ? 'contains digits but no type stands for it' : undefined;
}

/** The label of a placeholder: the flag it follows when that is a valid label, else the default of its type. */
function labelFor(flag: string | undefined, kind: string): string {
  const base = (flag ?? '').split('-').join('_').replace(/^_+/, '');
  const fromFlag = base.length > 0 && base.length <= LABEL_MAX && LETTERS.includes(base[0] as string) && [...base].every((c) => LABEL_CHARS.includes(c));
  return fromFlag ? base : (DEFAULT_LABEL[kind] ?? 'v');
}

function volatileScan(shell: Shell, command: string): PatternSuggestion | undefined {
  const platform = platformOf(shell);
  const words = command.split(' ');
  const seen = new Map<string, number>();
  const unmatched: PatternUnmatched[] = [];
  const tokens = words.map((word, i) => {
    if (i === 0) {
      return word;
    }
    // A flag is never a value; `--opt=value` keeps its flag as a fixed prefix and only the value is looked at.
    const eq = word.startsWith('-') ? word.indexOf('=') : -1;
    if (word.startsWith('-') && eq <= 0) {
      return word;
    }
    const prefix = eq > 0 ? word.slice(0, eq + 1) : '';
    const value = word.slice(prefix.length);
    const typeText = typeOf(value);
    const spec = typeText === undefined ? undefined : parseTypeSpec(typeText);
    if (typeText === undefined || spec === undefined || !checkValue(spec, value, platform).ok) {
      const why = unmatchedReason(value);
      if (why !== undefined) {
        unmatched.push({ token: word, why });
      }
      return word;
    }
    const before = words[i - 1] as string;
    const flag = eq > 0 ? word.slice(0, eq) : before.startsWith('-') && !before.includes('=') ? before : undefined;
    const base = labelFor(flag === undefined ? undefined : flag.replace(/^-+/, ''), spec.kind);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return `${prefix}<${count === 1 ? base : `${base}${count}`}:${typeText}>`;
  });
  if (!tokens.some((t, i) => t !== words[i])) {
    return undefined;
  }
  return fromTemplate(shell, command, 'volatile', tokens.join(' '), unmatched);
}

/** Parse, match, describe: undefined when the text is not a template a policy can hold for this command. */
function fromTemplate(shell: Shell, command: string, source: PatternSuggestion['source'], text: string, unmatched: PatternUnmatched[], examples?: { accepts: string[]; refuses: string[] }): PatternSuggestion | undefined {
  const platform = platformOf(shell);
  let parsed: Template;
  try {
    parsed = parseTemplate(text, shell);
  } catch (e) {
    if (e instanceof TemplateError) {
      return undefined;
    }
    throw e;
  }
  if (!matchTemplate(parsed, command, platform).ok) {
    return undefined;
  }
  const words = command.split(' ');
  const params: PatternParam[] = [];
  parsed.tokens.forEach((token, i) => {
    if (token.kind === 'placeholder') {
      params.push({ label: token.label, type: canonicalType(token.spec), sample: (words[i] as string).slice(token.prefix?.length ?? 0), accepts: describeType(token.spec) });
    }
  });
  const shown = examples ?? (() => {
    const made = templateExamples(parsed, platform);
    return { accepts: made.accepted, refuses: made.refused.filter((line) => line.length <= REFUSED_PREVIEW_MAX) };
  })();
  if (shown.accepts.length === 0) {
    return undefined;
  }
  return { source, template: text, params, unmatched, accepts: shown.accepts, refuses: shown.refuses };
}

/**
 * The typed template that would cover `command` for `shell`, with what it accepts and refuses, or undefined: nothing in the command varies, the command
 * can never be allowed, or the template would not be one a policy can hold. Any input, of any type, is no suggestion.
 */
export function suggestPattern(shell: string, command: string): PatternSuggestion | undefined {
  if (!isShell(shell) || typeof command !== 'string' || command.length === 0) {
    return undefined;
  }
  const generic = proposeGenericEntry(shell, command);
  if (generic !== undefined) {
    const suggestion = fromTemplate(shell, command, 'read-only', generic.template, [], { accepts: generic.sampleAccepted, refuses: generic.sampleRefused });
    if (suggestion !== undefined) {
      return suggestion;
    }
  }
  // The command must be something an Allow can hold (the same checks as an Allow of the exact command): else no pattern either.
  if (unallowableCommand(shell, command) !== undefined) {
    return undefined;
  }
  return volatileScan(shell, command);
}
