import { actorNameProblem } from './actorDefinition.js';
import { aliasTableProblem, expandAliases, hasAliasMarker, type CommandAlias } from './commandAlias.js';
import { effectiveTable, proposalConflictMessage, proposalConflicts } from './aliasProposal.js';
import { parseCallerAsk, askRisk } from './callerAsk.js';
import { INPUT_FORMATS, InputDeclarationError, describeInput, parseInputDeclaration, type InputDeclaration } from './inputDeclaration.js';
import { MAX_TIMES } from './lifetime.js';
import { assertInputFields } from './inputFields.js';
import { SHELLS, commandTextProblem, type Shell } from './policy.js';
import { unallowableCommand } from './policyEdit.js';
import { suggestPattern } from './suggestPattern.js';
import { canonicalEntry, parseTemplate, placeholderShape, type EntryText } from './template.js';
import { TemplateError } from './typedParams.js';
import { getErrorMessage } from './errors.js';

// The manifest v1 of allow-set-request.md (decisions 157 to 163): the list of commands a tool needs, written by the tool, read by a human or an agent.
// Phase 1, the part with NO wire change: a strict validator and a summary. Pure, no I/O.
//
// A manifest grants nothing and runs nothing: it is information that pre-fills an Allow (like the ask of a held request). Only an admin-signed
// policy adds entries (hard rule 4). `name`, `tool`, `id` and `why` are DISPLAY DATA: never parsed by a rule, never part of what is signed. The identity
// of an entry is `(shell, text)`.
//
// Strict, in this order: the size (in bytes), JSON, no duplicate key (JSON.parse keeps the last one silently), the shape (an unknown key is refused,
// whatever its name: `__proto__` included), then every field against its limit. The rules of lifetime and stdin are the ones of `machine run` and
// `machine admin allow`: this file calls them (callerAsk.ts, inputDeclaration.ts), it never copies them. Every error names the entry, the field, the
// cause and the fix, in printable ASCII (a refused value may hold control or bidi characters: T-42).

export const MANIFEST_MAX_BYTES = 64 * 1024;
export const MANIFEST_MAX_ENTRIES = 50;
/** The policy allows 2048; 50 entries of 2048 could never be signed under the sealed cap of 64 KiB. */
export const MANIFEST_MAX_TEXT = 512;
export const MANIFEST_MAX_NAME = 60;
export const MANIFEST_MAX_ID = 40;

export interface ManifestEntry {
  /** 1-based position in the manifest. */
  index: number;
  /** Display only: `[a-z0-9-]{1,40}`, unique in the manifest. */
  id: string;
  /** The shell the text is checked against: the one of the entry, else the default given by the caller. */
  shell: Shell;
  shellFrom: 'entry' | 'default';
  /** The exact command or the typed template, as it would be signed. */
  text: string;
  kind: 'exact' | 'typed';
  /** The names of the command aliases `<@name>` the text uses, once per use, in order (absent: none). The text stays in ALIAS form: it is what is signed. */
  aliases?: string[];
  /** The names, among `aliases`, that the manifest itself DEFINES (#388): a proposal, not yet a definition of the target (absent: none). */
  byManifest?: string[];
  /** The FULL line the text stands for, when every alias it uses is known: from the alias table of the target given to the parser, or defined by the manifest (display and check data, never on the wire, never signed). */
  expanded?: string;
  why?: string;
  /** A lifetime hint: at most one of `times` and `for`. */
  times?: number;
  for?: string;
  /** The input the entry accepts, as `machine admin allow --stdin` would declare it. */
  stdin?: InputDeclaration;
  /** The entry asks for MESSAGES to this actor of the target (MACH-331), not for a command run in a shell. */
  actor?: string;
}

export interface Manifest {
  v: 1;
  name: string;
  tool?: string;
  /** The definitions the manifest PROPOSES, sorted by name (absent: none). A proposal grants nothing: only an admin-signed policy body defines an alias (hard rule 4). */
  aliases?: CommandAlias[];
  entries: ManifestEntry[];
}

export interface ManifestError {
  /** The id of the entry (`#3` when it has no valid id yet), absent for an error of the document. */
  entry?: string;
  index?: number;
  /** The key path: `text`, `stdin.max`, `entries`, `manifest` for the document itself. */
  field: string;
  /** The cause. */
  message: string;
  /** What to do about it. */
  fix: string;
}

export type ManifestResult = { ok: true; manifest: Manifest } | { ok: false; errors: ManifestError[] };

const PRINTABLE = /^[\x20-\x7e]+$/;
const ID = /^[a-z0-9-]{1,40}$/;
const TOP_KEYS = ['v', 'name', 'tool', 'aliases', 'entries'];
const ALIAS_KEYS = ['name', 'text'];
const ENTRY_KEYS = ['id', 'shell', 'text', 'why', 'times', 'for', 'stdin', 'actor'];
const STDIN_KEYS = ['format', 'chars', 'max', 'fields'];
const UNKNOWN_KEYS_SHOWN = 5;
const SHOWN_MAX = 40;
const MESSAGE_MAX = 400;
const TYPES = 'enum, int, duration, name, port, hexid, uuid';

/** Printable ASCII only, whatever was in the refused value. */
const ascii = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');
const own = (o: Record<string, unknown>, key: string): unknown => (Object.hasOwn(o, key) ? o[key] : undefined);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function shown(value: unknown): string {
  if (typeof value === 'string') {
    return JSON.stringify(value.length > SHOWN_MAX ? `${value.slice(0, SHOWN_MAX)}...` : value);
  }
  if (Array.isArray(value)) {
    return 'an array';
  }
  if (isObject(value)) {
    return 'an object';
  }
  return String(value);
}

function error(field: string, message: string, fix: string, at?: { id?: string; index: number }): ManifestError {
  const base = { field: ascii(field), message: ascii(message).slice(0, MESSAGE_MAX), fix: ascii(fix) };
  return at === undefined ? base : { ...base, entry: at.id ?? `#${at.index}`, index: at.index };
}

/** One line, printable ASCII: `entry "flow-show" (#2), field text: <cause>. Fix: <fix>`. */
export function formatManifestError(problem: ManifestError): string {
  const where = problem.entry === undefined ? `field ${problem.field}` : `entry "${problem.entry}" (#${problem.index ?? '?'}), field ${problem.field}`;
  return ascii(`${where}: ${problem.message.replace(/[.\s]+$/, '')}. Fix: ${problem.fix}`);
}

/** The first key written twice in the same object of a document that JSON.parse already accepted, or undefined. */
function duplicateKey(text: string): string | undefined {
  // null: an array, a Set: the keys already seen in that object
  const stack: Array<Set<string> | null> = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === '{') {
      stack.push(new Set());
    } else if (c === '[') {
      stack.push(null);
    } else if (c === '}' || c === ']') {
      stack.pop();
    } else if (c === '"') {
      let end = i + 1;
      while (text[end] !== '"') {
        end += text[end] === '\\' ? 2 : 1;
      }
      const keys = stack[stack.length - 1];
      if (keys !== undefined && keys !== null) {
        let next = end + 1;
        while (text[next] === ' ' || text[next] === '\t' || text[next] === '\n' || text[next] === '\r') {
          next++;
        }
        if (text[next] === ':') {
          const key = JSON.parse(text.slice(i, end + 1)) as string;
          if (keys.has(key)) {
            return key;
          }
          keys.add(key);
        }
      }
      i = end;
    }
  }
  return undefined;
}

function unknownKeys(o: Record<string, unknown>, known: string[], prefix: string, out: ManifestError[], at?: { id?: string; index: number }): void {
  const bad = Object.keys(o).filter((k) => !known.includes(k));
  for (const key of bad.slice(0, UNKNOWN_KEYS_SHOWN)) {
    out.push(error(`${prefix}${key.slice(0, SHOWN_MAX)}`, `unknown key ${JSON.stringify(key.slice(0, SHOWN_MAX))} (a manifest v1 is strict: it knows ${known.join(', ')})`, 'remove it, or check its spelling', at));
  }
  if (bad.length > UNKNOWN_KEYS_SHOWN) {
    out.push(error(`${prefix}...`, `${bad.length - UNKNOWN_KEYS_SHOWN} more unknown keys`, 'remove them', at));
  }
}

const PRINTABLE_FIX = 'write 1 to 60 printable ASCII characters (no accent, tab or line break)';

function displayText(value: unknown, field: string, max: number, out: ManifestError[]): string | undefined {
  if (typeof value !== 'string') {
    out.push(error(field, `${field} must be a text, got ${shown(value)}`, PRINTABLE_FIX.replace('60', String(max))));
    return undefined;
  }
  if (value.trim().length === 0 || value.length > max || !PRINTABLE.test(value)) {
    const cause = value.length === 0 ? `${field} is empty` : value.trim().length === 0 ? `${field} holds only spaces` : value.length > max ? `${field} has ${value.length} characters, at most ${max}` : `${field} must be printable ASCII (no accent, control or direction character)`;
    out.push(error(field, cause, PRINTABLE_FIX.replace('60', String(max))));
    return undefined;
  }
  return value;
}

/** What to do about a refusal of the grammar of a typed text (the words of `parseTemplate`, which the target and the Allow run too). */
function textFix(detail: string): string {
  if (/unknown type "(text|string)/.test(detail)) {
    return `free text is never a type: use one of ${TYPES}, or allow the exact command from the Allow page`;
  }
  if (/unknown type/.test(detail)) {
    return `use one of ${TYPES}, or allow the exact command from the Allow page`;
  }
  if (/phase 2/.test(detail)) {
    return 'the types path, host and ref are not built yet (typed-params-phase2.md): write the exact entry for each value your tool really uses';
  }
  return 'write a complete <label:type> placeholder (machine admin allow --help), or an exact command without any <label:type> text, or allow the exact command from the Allow page';
}

/** One line, no table: every alias token of the text stands for a fixed word, so that the SHAPE of the entry (exact or typed, glued or reserved tokens) is checked offline. */
function standInTable(text: string): CommandAlias[] {
  const names = new Set([...text.matchAll(/<@([a-z][a-z0-9_-]{0,31})>/g)].map((m) => m[1] as string));
  return [...names].map((name) => ({ name, text: 'alias-text' }));
}

/**
 * The entry text as it would be signed: exact or typed, with the checks of an Allow and of `machine run` (no key needed).
 *
 * A text may name command aliases `<@name>` (command-aliases.md section 7). It stays in alias form; every check below reads the line it stands for. With the alias
 * table of the target (`aliases`) that line is the real expansion (an unknown alias is refused with the fix); without it (an offline check) a stand-in word
 * replaces each alias, so that only the shape is checked and nothing is expanded.
 */
function checkText(value: unknown, shell: Shell, out: ManifestError[], at: { id?: string; index: number }, aliases: readonly CommandAlias[] | undefined, defined: readonly CommandAlias[]): { text: string; kind: 'exact' | 'typed'; identity: string; uses: string[]; byManifest: string[]; expanded?: string } | undefined {
  if (typeof value !== 'string') {
    out.push(error('text', `text must be the command or the typed template as a text, got ${shown(value)}`, 'write it as it would be signed, for example "flow status"', at));
    return undefined;
  }
  if (value.length > MANIFEST_MAX_TEXT) {
    out.push(error('text', `text has ${value.length} characters, at most ${MANIFEST_MAX_TEXT} in a manifest (a policy allows 2048, 50 entries of that size could never be signed)`, 'allow the exact command from the Allow page, or write a shorter typed template', at));
    return undefined;
  }
  const problem = commandTextProblem(value);
  if (problem !== undefined) {
    out.push(error('text', problem, 'write the command on one line in printable ASCII, as it would be signed', at));
    return undefined;
  }
  let line = value;
  let uses: string[] = [];
  let known = true;
  if (hasAliasMarker(value)) {
    // The table of the target (when given) plus the definitions of the manifest for names it lacks; offline, the definitions of the manifest and a stand-in word for every other name.
    const table = aliases !== undefined ? effectiveTable(aliases, defined) : [...defined, ...standInTable(value).filter((s) => !defined.some((d) => d.name === s.name))];
    const r = expandAliases(value, table);
    if (!r.ok) {
      const fix =
        r.kind === 'unknown'
          ? `define it first on the target (machine admin cmd-alias set <machine> ${r.alias as string} "<text>"; machine admin cmd-alias list <machine> shows the defined ones), propose its definition in the "aliases" key of the manifest ({"name":"${r.alias as string}","text":"<the command>"}), or write the full command`
          : r.kind === 'reserved' || r.kind === 'stray'
            ? 'write the alias as a whole word <@name> between spaces, or write the full command'
            : 'shorten the alias text or the command, or write the full command';
      out.push(error('text', r.rule, fix, at));
      return undefined;
    }
    line = r.text;
    uses = r.uses;
    known = aliases !== undefined || uses.every((n) => defined.some((d) => d.name === n));
  }
  let parsed: EntryText = { kind: 'exact', command: line };
  // A text with a placeholder shape must be a complete typed entry, never an exact one (the rule of the Allow).
  if (placeholderShape(line) !== undefined) {
    try {
      parsed = { kind: 'typed', template: parseTemplate(line, shell) };
    } catch (e) {
      if (!(e instanceof TemplateError)) {
        throw e;
      }
      out.push(error('text', uses.length > 0 && known ? `${e.detail} (the entry reads ${JSON.stringify(line)} after expanding ${uses.map((n) => `<@${n}>`).join(', ')})` : e.detail, textFix(e.detail), at));
      return undefined;
    }
  }
  // The typed text just parsed IS the check of a typed entry; an exact text must be one that an Allow of the exact command can hold (decision 123).
  const never = parsed.kind === 'exact' ? unallowableCommand(shell, line) : undefined;
  if (never !== undefined) {
    out.push(error('text', never.message, 'change the command, or allow the exact command from the Allow page', at));
    return undefined;
  }
  // The identity of an entry with aliases is its expansion when every alias is known; offline the alias form itself (the stand-in would make two aliases equal).
  const identity = uses.length > 0 && !known ? `alias\u0000${shell}\u0000${value}` : canonicalEntry(shell, parsed);
  const byManifest = [...new Set(uses.filter((n) => defined.some((d) => d.name === n)))];
  return { text: value, kind: parsed.kind, identity, uses, byManifest, ...(uses.length > 0 && known ? { expanded: line } : {}) };
}

function checkStdin(value: unknown, out: ManifestError[], at: { id?: string; index: number }): InputDeclaration | undefined {
  const fail = (field: string, message: string, fix: string): undefined => {
    out.push(error(field === 'stdin' ? field : `stdin.${field}`, message, fix, at));
    return undefined;
  };
  if (!isObject(value)) {
    return fail('stdin', `stdin must be an object {format, chars, max, fields}, got ${shown(value)}`, 'write {"format":"text","chars":["letters","digits","space"],"max":"64k"} or leave stdin out');
  }
  const before = out.length;
  unknownKeys(value, STDIN_KEYS, 'stdin.', out, at);
  const format = own(value, 'format');
  const chars = own(value, 'chars');
  const max = own(value, 'max');
  if (typeof format !== 'string') {
    return fail('format', `stdin.format must be one of ${INPUT_FORMATS.join(', ')}, got ${shown(format)}`, `write "format":"text" or "format":"json"`);
  }
  if (!Array.isArray(chars)) {
    return fail('chars', `stdin.chars must be an array of families, got ${shown(chars)} (there is no implicit set: the characters of the payload are a whitelist)`, 'list the families that may appear, for example ["letters","digits","space"] (the whole list: machine admin allow --help)');
  }
  const names = chars as unknown[];
  const badName = names.find((n) => typeof n !== 'string' || n.length === 0 || n.includes('+'));
  if (badName !== undefined || names.length === 0) {
    return fail('chars', names.length === 0 ? 'stdin.chars is empty (there is no implicit set)' : `stdin.chars holds ${shown(badName)}: each item is ONE family name (a union is the list itself, not a text with +)`, 'list one family per item, for example ["letters","digits","space"] (the whole list: machine admin allow --help)');
  }
  if (max !== undefined && typeof max !== 'string') {
    return fail('max', `stdin.max must be a text like "64k" (KiB, at most 512k) or a number of bytes as a text, got ${shown(max)}`, 'write "max":"64k"');
  }
  try {
    // The very parser of `machine admin allow --stdin text|json --stdin-max --stdin-chars` (decision 114): the rules are the Allow's, not a copy.
    const { declaration } = parseInputDeclaration({ format, chars: (names as string[]).join('+'), ...(max === undefined ? {} : { max }) }, 'stdin.format');
    const fields = own(value, 'fields');
    if (fields !== undefined) {
      if (declaration.format !== 'json') {
        return fail('fields', 'stdin.fields needs format json', 'write "format":"json", or leave fields out');
      }
      try {
        // The check of the signed form (inputFields.ts): what is accepted here is what the policy accepts.
        assertInputFields(fields, 'stdin.fields');
      } catch (e) {
        if (!(e instanceof InputDeclarationError)) {
          throw e;
        }
        return fail('fields', getErrorMessage(e), 'write a list of {"key":"id","type":{"kind":"uuid"},"optional":true} (kinds: enum, int, name, uuid, hexid, duration, port, text, list; stdin-input.md), or leave fields out');
      }
      declaration.fields = fields;
    }
    return out.length === before ? declaration : undefined;
  } catch (e) {
    if (!(e instanceof InputDeclarationError)) {
      throw e;
    }
    const message = getErrorMessage(e).replace(/--stdin-chars/g, 'stdin.chars').replace(/--stdin-max/g, 'stdin.max');
    if (getErrorMessage(e).includes('--stdin-max')) {
      return fail('max', message, 'give max as a text: "64k" (KiB, at most 512k) or a number of bytes as a text, for example "65536"');
    }
    if (getErrorMessage(e).includes('--stdin-chars')) {
      return fail('chars', message, 'list the families as ["letters","digits","space"] (json goes with format json; utf8-text stands alone or with json; the whole list: machine admin allow --help)');
    }
    return fail('format', message, `write "format":"text" or "format":"json" (xml is not built)`);
  }
}

function checkEntry(raw: unknown, index: number, defaultShell: Shell, out: ManifestError[], aliases: readonly CommandAlias[] | undefined, defined: readonly CommandAlias[]): { entry?: ManifestEntry; identity?: string } {
  if (!isObject(raw)) {
    out.push(error(`entries[${index}]`, `entry ${index} must be an object {id, text, ...}, got ${shown(raw)}`, 'write {"id":"flow-status","text":"flow status"}'));
    return {};
  }
  const problems: ManifestError[] = [];
  const idValue = own(raw, 'id');
  const validId = typeof idValue === 'string' && ID.test(idValue) ? idValue : undefined;
  const at = validId === undefined ? { index } : { id: validId, index };
  unknownKeys(raw, ENTRY_KEYS, '', problems, at);
  if (validId === undefined) {
    problems.push(error('id', idValue === undefined ? 'id is missing' : `id ${shown(idValue)} is not valid`, 'write 1 to 40 characters from [a-z0-9-] (lower-case letters, digits, hyphen; it only names the entry in messages)', at));
  }
  const shellValue = own(raw, 'shell');
  let shell: Shell = defaultShell;
  if (shellValue !== undefined) {
    if (typeof shellValue === 'string' && (SHELLS as readonly string[]).includes(shellValue)) {
      shell = shellValue as Shell;
    } else {
      problems.push(error('shell', `shell ${shown(shellValue)} is not a shell`, `write one of ${SHELLS.join(', ')}, or leave shell out to take the one of the connection to the target`, at));
    }
  }
  const checked = checkText(own(raw, 'text'), shell, problems, at, aliases, defined);
  const entry: ManifestEntry | undefined = checked === undefined || validId === undefined ? undefined : { index, id: validId, shell, shellFrom: shellValue === undefined ? 'default' : 'entry', text: checked.text, kind: checked.kind, ...(checked.uses.length > 0 ? { aliases: checked.uses } : {}), ...(checked.byManifest.length > 0 ? { byManifest: checked.byManifest } : {}), ...(checked.expanded === undefined ? {} : { expanded: checked.expanded }) };
  const whyValue = own(raw, 'why');
  if (whyValue !== undefined) {
    const r = parseCallerAsk({ why: whyValue });
    if (r.ok) {
      if (entry !== undefined) {
        entry.why = r.ask.why as string;
      }
    } else {
      problems.push(error('why', r.message, 'write 1 to 200 printable ASCII characters (no accent, tab or line break), or leave why out', at));
    }
  }
  const timesValue = own(raw, 'times');
  const forValue = own(raw, 'for');
  if (timesValue !== undefined && forValue !== undefined) {
    problems.push(error('times', 'times and for are both given: an entry is limited by a number of calls or by a duration, never both', 'keep one of times and for', at));
  } else {
    if (timesValue !== undefined) {
      const r = parseCallerAsk({ times: timesValue });
      if (r.ok) {
        if (entry !== undefined) {
          entry.times = r.ask.times as number;
        }
      } else {
        problems.push(error('times', r.message, `write a whole number from 1 to ${MAX_TIMES} (no sign, no decimal), or leave times out`, at));
      }
    }
    if (forValue !== undefined) {
      const r = parseCallerAsk({ for: forValue });
      if (r.ok) {
        if (entry !== undefined) {
          entry.for = r.ask.for as string;
        }
      } else {
        problems.push(error('for', r.message, 'write "permanent" or a duration like "30m", "2h", "7d" (at most 365d), or leave for out', at));
      }
    }
  }
  const stdinValue = own(raw, 'stdin');
  if (stdinValue !== undefined) {
    const declaration = checkStdin(stdinValue, problems, at);
    if (declaration !== undefined && entry !== undefined) {
      entry.stdin = declaration;
    }
  }
  const actorValue = own(raw, 'actor');
  if (actorValue !== undefined) {
    const problem = actorNameProblem(actorValue);
    if (problem !== undefined) {
      problems.push(error('actor', problem, 'write the name of an actor of the target, or leave actor out for a command', at));
    } else if (entry !== undefined) {
      entry.actor = actorValue as string;
    }
  }
  out.push(...problems);
  return problems.length === 0 && entry !== undefined && checked !== undefined ? { entry, identity: checked.identity } : {};
}

/**
 * The refusal of a manifest above the cap. A front-end that knows the size before it reads the text (a file, a pipe) calls it without reading the whole
 * input; `atLeast` says the size is the part it read, not the whole.
 */
export function manifestSizeError(bytes: number, atLeast = false): ManifestError {
  return error('manifest', `the manifest is ${atLeast ? 'at least ' : ''}${bytes} bytes, above the ${MANIFEST_MAX_BYTES} bytes (64 KiB) a set may hold`, `keep each manifest under ${MANIFEST_MAX_BYTES} bytes (64 KiB): split it into two manifests, or shorten the texts (at most ${MANIFEST_MAX_TEXT} characters each, ${MANIFEST_MAX_ENTRIES} entries)`);
}

const ALIAS_FIX = 'write {"name":"flow","text":"/usr/bin/flow"}: a lower case name (at most 32 characters) and a fixed text of 1 to 512 printable ASCII characters with single spaces, without <@ or <label:type>; at most 32 definitions, or omit "aliases"';

/**
 * The definitions a manifest proposes (#388). The shape is checked here (an unknown subkey is refused, as everywhere in a manifest v1); the names, the texts, the
 * duplicates and the limit are checked by `aliasTableProblem`, the very rule of the signed policy: no second validator. With the table of the target, a definition
 * for a name it already defines with ANOTHER text is refused (a changed meaning widens every entry that uses it: `machine admin cmd-alias set` is the way); the same text is a no-op.
 */
function checkAliasDefinitions(value: unknown, table: readonly CommandAlias[] | undefined, out: ManifestError[]): CommandAlias[] | undefined {
  const before = out.length;
  if (!Array.isArray(value)) {
    out.push(error('aliases', `aliases must be a list of {name, text}, got ${shown(value)}`, ALIAS_FIX));
    return undefined;
  }
  if (value.length === 0) {
    out.push(error('aliases', 'aliases is empty: omit the key when the manifest defines no command alias', ALIAS_FIX));
    return undefined;
  }
  const items: CommandAlias[] = [];
  value.forEach((raw, i) => {
    if (!isObject(raw)) {
      out.push(error(`aliases[${i + 1}]`, `alias ${i + 1} must be an object { name, text }, got ${shown(raw)}`, ALIAS_FIX));
      return;
    }
    unknownKeys(raw, ALIAS_KEYS, `aliases[${i + 1}].`, out);
    items.push({ name: own(raw, 'name') as string, text: own(raw, 'text') as string });
  });
  if (out.length > before) {
    return undefined;
  }
  // Sorted for the reader of the policy (a table is sorted by name); a name that is not a string is refused by the same function below.
  const sorted = [...items].sort((a, b) => (String(a.name) < String(b.name) ? -1 : String(a.name) > String(b.name) ? 1 : 0));
  const problem = aliasTableProblem(sorted);
  if (problem !== undefined) {
    out.push(error('aliases', problem, ALIAS_FIX));
    return undefined;
  }
  for (const c of proposalConflicts(sorted, table)) {
    out.push(error(`aliases.${c.name}`, proposalConflictMessage(c), 'keep the definition out of the manifest (the target already defines that name), or change the alias on the target first with machine admin cmd-alias set'));
  }
  return out.length > before ? undefined : sorted;
}

/**
 * Validates a manifest v1. `defaultShell` is the shell of an entry that names none (decision 71: the shell of the connection to the target); the texts are
 * checked against the shell they will be signed under. `aliases`: the command aliases of the signed policy of the target; given (even empty), a text that names an
 * alias is expanded with it (unknown alias refused), absent, only the shape is checked. The table is validated by `aliasTableProblem`, the very rule of the policy
 * (no alias inside an alias, no typed placeholder in an alias text): a manifest cannot define or change an alias. Returns every problem found (the tool author fixes them in one pass), or the typed manifest.
 */
export function parseManifest(json: string, defaultShell: Shell, aliases?: readonly CommandAlias[]): ManifestResult {
  if (!(SHELLS as readonly string[]).includes(defaultShell)) {
    throw new Error(`parseManifest: default shell "${String(defaultShell)}" is not one of ${SHELLS.join(', ')}`);
  }
  const refuse = (message: string, fix: string): ManifestResult => ({ ok: false, errors: [error('manifest', message, fix)] });
  if (aliases !== undefined && aliases.length > 0) {
    const tableProblem = aliasTableProblem(aliases);
    if (tableProblem !== undefined) {
      return refuse(`the alias table of the target is not valid (${tableProblem})`, 'a signed policy never holds such a table: refresh the policy with machine admin cmd-alias list <machine>, or define the alias again with machine admin cmd-alias set');
    }
  }
  if (typeof json !== 'string') {
    return refuse('the manifest is not a text', 'give the JSON document as UTF-8 text');
  }
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > MANIFEST_MAX_BYTES) {
    return { ok: false, errors: [manifestSizeError(bytes)] };
  }
  if (json.charCodeAt(0) === 0xfeff) {
    return refuse('the manifest starts with a byte order mark (BOM)', 'write it as UTF-8 without BOM (PowerShell: Set-Content -Encoding utf8NoBOM, or pipe the output of the tool without Out-File)');
  }
  let document: unknown;
  try {
    document = JSON.parse(json);
  } catch (e) {
    return refuse(`the manifest is not valid JSON (${(e as Error).message.slice(0, 120)})`, 'fix the JSON: the tool must print one JSON document and nothing else on stdout');
  }
  if (!isObject(document)) {
    return refuse(`the manifest must be a JSON object {"v":1,"name":...,"entries":[...]}, got ${Array.isArray(document) ? 'an array' : document === null ? 'null' : `a ${typeof document}`}`, 'write {"v":1,"name":"my tool","entries":[{"id":"status","text":"my-tool status"}]}');
  }
  const twice = duplicateKey(json);
  if (twice !== undefined) {
    return refuse(`the key ${JSON.stringify(twice.slice(0, SHOWN_MAX))} is written twice in the same object (a JSON reader silently keeps the last one)`, 'write each key once');
  }
  const errors: ManifestError[] = [];
  unknownKeys(document, TOP_KEYS, '', errors);
  const version = own(document, 'v');
  if (version !== 1) {
    errors.push(error('v', version === undefined ? 'v is missing' : `v is ${shown(version)}, this build reads the manifest version 1`, typeof version === 'number' && version > 1 ? 'run `machine cli update` on this machine, or write a manifest v1' : 'write "v":1 (the number)'));
  }
  const name = displayText(own(document, 'name'), 'name', MANIFEST_MAX_NAME, errors);
  const toolValue = own(document, 'tool');
  const tool = toolValue === undefined ? undefined : displayText(toolValue, 'tool', MANIFEST_MAX_NAME, errors);
  const proposals = own(document, 'aliases') === undefined ? undefined : checkAliasDefinitions(own(document, 'aliases'), aliases, errors);
  const defined = proposals ?? [];
  const list = own(document, 'entries');
  const entries: ManifestEntry[] = [];
  if (!Array.isArray(list) || list.length === 0 || list.length > MANIFEST_MAX_ENTRIES) {
    const cause = !Array.isArray(list) ? `entries must be an array of 1 to ${MANIFEST_MAX_ENTRIES} entries, got ${shown(list)}` : list.length === 0 ? 'entries is empty: a manifest asks for at least one command' : `entries holds ${list.length} entries, at most ${MANIFEST_MAX_ENTRIES}`;
    errors.push(error('entries', cause, list !== undefined && Array.isArray(list) && list.length > MANIFEST_MAX_ENTRIES ? `send two manifests (split the entries), or write typed templates that cover several values with one entry` : `write "entries":[{"id":"status","text":"my-tool status"}]`));
  } else {
    const ids = new Map<string, number>();
    const identities = new Map<string, string>();
    list.forEach((raw, i) => {
      const index = i + 1;
      const { entry, identity } = checkEntry(raw, index, defaultShell, errors, aliases, defined);
      const id = isObject(raw) && typeof own(raw, 'id') === 'string' && ID.test(own(raw, 'id') as string) ? (own(raw, 'id') as string) : undefined;
      if (id !== undefined) {
        const first = ids.get(id);
        if (first !== undefined) {
          errors.push(error('id', `entries ${first} and ${index} have the same id`, 'give every entry a unique id (it only names the entry in messages)', { id, index }));
        } else {
          ids.set(id, index);
        }
      }
      if (entry !== undefined && identity !== undefined) {
        const same = identities.get(identity);
        if (same !== undefined) {
          errors.push(error('text', `entries ${JSON.stringify(same)} and ${JSON.stringify(entry.id)} are the same entry (same shell, same text: the policy would hold one)`, 'remove one of them', { id: entry.id, index }));
        } else {
          identities.set(identity, entry.id);
        }
        entries.push(entry);
      }
    });
  }
  if (errors.length > 0 || name === undefined) {
    return { ok: false, errors };
  }
  return { ok: true, manifest: { v: 1, name, ...(tool === undefined ? {} : { tool }), ...(proposals === undefined ? {} : { aliases: proposals }), entries } };
}

export interface ManifestSummaryItem {
  index: number;
  id: string;
  shell: Shell;
  shellFrom: 'entry' | 'default';
  kind: 'exact' | 'typed';
  text: string;
  /** The names of the command aliases the text uses, and the FULL line it stands for when the table of the target was known (absent: not expanded). */
  aliases?: string[];
  expanded?: string;
  /** The aliases of the text that this manifest defines (a proposal). */
  byManifest?: string[];
  why?: string;
  /** `50 calls`, `30d`, `permanent` or `no hint`. */
  lifetime: string;
  /** The part of the hint the owner must see flagged (permanent, many calls, a long duration), as for the ask of a held request. */
  flag?: string;
  stdin?: string;
  actor?: string;
  /** For an EXACT entry that carries a changing value or a read-only command: the typed template that would cover it. Never applied: the entry stays as written. */
  suggestion?: { template: string; source: 'read-only' | 'volatile' };
}

export interface ManifestSummary {
  name: string;
  tool?: string;
  entries: number;
  exact: number;
  typed: number;
  withStdin: number;
  suggestions: number;
  /** The definitions the manifest proposes, sorted by name, in full. */
  aliases?: CommandAlias[];
  items: ManifestSummaryItem[];
}

/** What a manifest asks for, short and human: counts, and per entry the lifetime hint, the stdin rule and the typed form that `suggestPattern` finds. */
export function summarizeManifest(manifest: Manifest): ManifestSummary {
  const items = manifest.entries.map((e): ManifestSummaryItem => {
    const ask = { ...(e.times === undefined ? {} : { times: e.times }), ...(e.for === undefined ? {} : { for: e.for }) };
    const flag = askRisk(ask);
    // A suggestion reads the line that would run: none for an alias entry whose expansion is not known.
    const found = e.kind === 'exact' && (e.aliases === undefined || e.expanded !== undefined) ? suggestPattern(e.shell, e.expanded ?? e.text) : undefined;
    return {
      index: e.index,
      id: e.id,
      shell: e.shell,
      shellFrom: e.shellFrom,
      kind: e.kind,
      text: e.text,
      ...(e.aliases === undefined ? {} : { aliases: e.aliases }),
      ...(e.expanded === undefined ? {} : { expanded: e.expanded }),
      ...(e.byManifest === undefined ? {} : { byManifest: e.byManifest }),
      ...(e.why === undefined ? {} : { why: e.why }),
      lifetime: e.times !== undefined ? plural(e.times, 'call', 'calls') : (e.for ?? 'no hint'),
      ...(flag === undefined ? {} : { flag }),
      ...(e.stdin === undefined ? {} : { stdin: describeInput(e.stdin) }),
      ...(e.actor === undefined ? {} : { actor: e.actor }),
      ...(found === undefined ? {} : { suggestion: { template: found.template, source: found.source } }),
    };
  });
  return {
    name: manifest.name,
    ...(manifest.tool === undefined ? {} : { tool: manifest.tool }),
    entries: items.length,
    exact: items.filter((i) => i.kind === 'exact').length,
    typed: items.filter((i) => i.kind === 'typed').length,
    withStdin: items.filter((i) => i.stdin !== undefined).length,
    suggestions: items.filter((i) => i.suggestion !== undefined).length,
    ...(manifest.aliases === undefined ? {} : { aliases: manifest.aliases }),
    items,
  };
}

/** The summary as text: printable ASCII, one line per entry, the typed form under an exact entry that has one. */
export function formatManifestSummary(s: ManifestSummary): string {
  const lines = [`${s.name}${s.tool === undefined ? '' : ` (${s.tool})`}: ${plural(s.entries, 'entry', 'entries')} (${s.exact} exact, ${s.typed} typed)`];
  if (s.aliases !== undefined) {
    lines.push(`  command aliases this manifest proposes (${s.aliases.length}): proposed, not defined; the admin who signs reads each text in full and the entries that use it`);
    for (const a of s.aliases) {
      const users = s.items.filter((i) => i.byManifest?.includes(a.name));
      lines.push(`    <@${a.name}> = ${JSON.stringify(a.text)}  ${users.length === 0 ? 'used by no entry: it is not added to the policy' : `used by ${users.map((u) => `entry ${u.index}`).join(', ')}`}`);
    }
  }
  for (const i of s.items) {
    lines.push(`  ${i.index}. ${i.id} [${i.shell}] ${i.text}  ${i.lifetime}${i.flag === undefined ? '' : `  FLAG: ${i.flag}`}`);
    if (i.actor !== undefined) {
      lines.push(`       message to actor "${i.actor}" (not run in a shell)`);
    }
    if (i.expanded !== undefined) {
      const by = i.byManifest === undefined ? '' : ` (${i.byManifest.map((n) => `<@${n}>`).join(', ')} defined by this manifest: proposed, not yet defined on the target)`;
      lines.push(`       expands to: ${i.expanded}${by}`);
    } else if (i.aliases !== undefined) {
      lines.push(`       not expanded here (${[...new Set(i.aliases)].map((n) => `<@${n}>`).join(', ')}): only the target knows its alias table; \`machine batch-allow <machine> --manifest <file> --status\` shows the expansion and creates nothing`);
    }
    if (i.stdin !== undefined) {
      lines.push(`       ${i.stdin}`);
    }
    if (i.suggestion !== undefined) {
      lines.push(`       typed form: ${i.suggestion.template} (${i.suggestion.source}; the entry stays as written, write the typed form in the manifest to cover every value)`);
    }
  }
  lines.push('a manifest grants nothing and runs nothing: only an admin-signed allow list adds entries (nothing was sent, nothing was signed)');
  // Every field printed here was validated as printable ASCII by parseManifest.
  return `${lines.join('\n')}\n`;
}
