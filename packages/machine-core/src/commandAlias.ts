import { placeholderShape } from './template.js';

// Command aliases `<@name>` (command-aliases.md, decision 183). Pure, no I/O; imported by path (`@wadeck-app/machine-core/src/commandAlias.js`) by machine-webcrypto: keep it free of node: imports.
//
// An alias is a fixed text defined by the admin per target machine and signed in the policy body (version 5). An entry or a request names it as a WHOLE
// space-separated token `<@name>`; `expandAliases` replaces the token by the text, in ONE pass (the output is never rescanned). Every later step (shape
// check, parse, match, safety checks) sees only the expanded line. Nothing here reads a request to find a text: a request can only SELECT a name.

export const ALIAS_MAX_COUNT = 32;
export const ALIAS_MAX_USES = 8;
export const ALIAS_TEXT_MAX = 512;
/** The longest expanded line (the same limit as any command line). */
export const ALIAS_LINE_MAX = 2048;

/** One definition of the policy body: `name` and the fixed `text` it stands for. */
export interface CommandAlias {
  name: string;
  text: string;
}

const NAME_RULE = 'a name starts with a lower case letter, then lower case letters, digits, _ or -, 32 characters at most';
const ALIAS_TOKEN = /^<@([a-z][a-z0-9_-]{0,31})>$/;
/** A well formed alias token followed by more text in the same word (`<@sbx>x`): a glued alias, not a parameter form. */
const ALIAS_GLUED = /^<@[a-z][a-z0-9_-]{0,31}>[\x21-\x7e]+$/;
const NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const TEXT_CHARS = /^[\x21-\x7e]+(?: [\x21-\x7e]+)*$/;

/** True when the text holds `<@` anywhere: it is then an alias use, or refused. */
export const hasAliasMarker = (text: string): boolean => text.includes('<@');

/** Why an alias text is refused, or undefined: 1 to 512 printable ASCII characters, single inner spaces, no `<@`, no placeholder shape. */
export function aliasTextProblem(text: unknown): string | undefined {
  if (typeof text !== 'string') {
    return 'the text must be a string';
  }
  if (text.length === 0) {
    return 'the text must not be empty';
  }
  if (text.length > ALIAS_TEXT_MAX) {
    return `the text is ${text.length} characters, the limit is ${ALIAS_TEXT_MAX}`;
  }
  if (text.startsWith(' ') || text.endsWith(' ') || text.includes('  ')) {
    return 'the text must not start or end with a space or hold two spaces in a row (one space between words)';
  }
  if (!TEXT_CHARS.test(text)) {
    return 'the text must use printable ASCII only (no control or non-ASCII characters)';
  }
  if (text.includes('<@')) {
    return 'the text must not hold <@ (an alias never holds another alias: one pass, no recursion)';
  }
  const shape = placeholderShape(text);
  if (shape !== undefined) {
    return `the text holds ${JSON.stringify(shape)}, the shape of a typed placeholder <label:type>: an alias is fixed text, it cannot hide a typed parameter`;
  }
  return undefined;
}

/** Why a name is refused, or undefined. */
export function aliasNameProblem(name: unknown): string | undefined {
  if (typeof name !== 'string' || !NAME.test(name)) {
    return `the name ${JSON.stringify(name)} is not valid: ${NAME_RULE}`;
  }
  return undefined;
}

/**
 * Why a table of definitions is refused, or undefined: a non-empty list (the field is omitted when there is none), at most 32, sorted by name, no duplicate, each
 * one `{ name, text }` and nothing else.
 */
export function aliasTableProblem(table: unknown): string | undefined {
  if (!Array.isArray(table)) {
    return 'aliases must be a list (omit the field when there is no command alias)';
  }
  if (table.length === 0) {
    return 'aliases is empty: omit the field (a body without command alias is written without it, at its lowest version)';
  }
  if (table.length > ALIAS_MAX_COUNT) {
    return `aliases has ${table.length} entries, the limit is ${ALIAS_MAX_COUNT}: remove an alias first`;
  }
  let previous: string | undefined;
  for (const raw of table as unknown[]) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return 'every alias must be an object { name, text }';
    }
    const alias = raw as Record<string, unknown>;
    for (const key of Object.keys(alias)) {
      if (key !== 'name' && key !== 'text') {
        return `unknown field "${key}" in an alias (an alias is { name, text })`;
      }
    }
    const nameProblem = aliasNameProblem(alias.name);
    if (nameProblem !== undefined) {
      return nameProblem;
    }
    const name = alias.name as string;
    if (!('text' in alias)) {
      return `the alias <@${name}> has no text`;
    }
    const textProblem = aliasTextProblem(alias.text);
    if (textProblem !== undefined) {
      return `the alias <@${name}>: ${textProblem}`;
    }
    if (previous !== undefined && name === previous) {
      return `duplicate alias <@${name}>: one text per name`;
    }
    if (previous !== undefined && name < previous) {
      return `aliases must be sorted by name (<@${name}> comes after <@${previous}>)`;
    }
    previous = name;
  }
  return undefined;
}

export type AliasRefusalKind = 'unknown' | 'reserved' | 'stray' | 'too-many' | 'too-long';

export type ExpandResult =
  | {
      ok: true;
      /** The line to match, check and run. Equal to the input when it holds no alias. */
      text: string;
      /** The names used, in order, once per use. */
      uses: string[];
    }
  | { ok: false; kind: AliasRefusalKind; rule: string; alias?: string };

const RESERVED = 'is reserved for alias parameters (not available in this build)';

/**
 * Replaces every token `<@name>` of `text` by the text of its definition. The text is split on single spaces (as `matchTemplate` does); a token that is exactly
 * `<@name>` is replaced, every other token is kept byte for byte. Refused: a token that starts with `<@` and is not exactly `<@name>` (reserved), a `<@` inside a
 * longer token (an alias is a whole token: it can never build a path token or a flag value), an unknown name, more than 8 uses, a result above 2048 characters.
 */
export function expandAliases(text: string, table: readonly CommandAlias[]): ExpandResult {
  if (!hasAliasMarker(text)) {
    return { ok: true, text, uses: [] };
  }
  const known = new Map(table.map((a) => [a.name, a.text]));
  const parts = text.split(' ');
  const uses: string[] = [];
  const out: string[] = [];
  let length = parts.length - 1;
  for (const part of parts) {
    const match = ALIAS_TOKEN.exec(part);
    if (match === null) {
      if (part.startsWith('<@') && !ALIAS_GLUED.test(part)) {
        return { ok: false, kind: 'reserved', rule: `${JSON.stringify(part)}: <@name:...> ${RESERVED}; a command alias is written <@name> (a lower case name, nothing else in the token)` };
      }
      if (hasAliasMarker(part)) {
        return { ok: false, kind: 'stray', rule: `${JSON.stringify(part)} holds <@ inside a longer word: a command alias is a whole token <@name> separated by spaces (it cannot be glued to a flag, a path or a quote)` };
      }
      out.push(part);
      length += part.length;
      continue;
    }
    const name = match[1] as string;
    const value = known.get(name);
    if (value === undefined) {
      return { ok: false, kind: 'unknown', alias: name, rule: `unknown command alias <@${name}>` };
    }
    if (uses.length >= ALIAS_MAX_USES) {
      return { ok: false, kind: 'too-many', alias: name, rule: `a command holds at most ${ALIAS_MAX_USES} command aliases (<@${name}> is use number ${uses.length + 1})` };
    }
    uses.push(name);
    out.push(value);
    length += value.length;
    if (length > ALIAS_LINE_MAX) {
      return { ok: false, kind: 'too-long', alias: name, rule: `the command would reach ${length} characters after expanding <@${name}>, above ${ALIAS_LINE_MAX}: shorten the alias text or the command` };
    }
  }
  if (length > ALIAS_LINE_MAX) {
    // The alias that grew the line most is named (the fix is its text, or the command around it).
    const biggest = uses.reduce((a, b) => ((known.get(b) as string).length > (known.get(a) as string).length ? b : a));
    return { ok: false, kind: 'too-long', alias: biggest, rule: `the command would reach ${length} characters after expanding <@${biggest}>, above ${ALIAS_LINE_MAX}: shorten the alias text or the command` };
  }
  return { ok: true, text: out.join(' '), uses };
}
