import { canonicalType, checkValue, parseTypeSpec, sampleValues, TemplateError, type Platform, type TypeSpec } from './typedParams.js';

// The entry grammar of typed-parameters.md. Pure, no I/O; copied byte for byte into machine-webcrypto (a test keeps the copies identical).
//
// An entry text is exact (any printable ASCII, compared byte for byte, written by the admin) or typed: space-separated tokens, each one of
//   fixed word          orch, --tail, -n                     (whitelist of characters below)
//   placeholder         <n:int(1,500)>                       (the whole token)
//   prefix placeholder  --tail=<n:int(1,500)>                (a fixed word, `=`, then one placeholder)
// A text is typed only when it holds a placeholder shape (`<label:` or `<name>`, see `placeholderShape`): then it must parse completely, otherwise it
// is refused in plain words, never read as an exact one. Any other text is exact, a lone `<` or `>` (shell redirection) included.

export const MAX_TEXT = 2048;
export const MAX_PLACEHOLDERS = 8;

type EntryShell = 'cmd' | 'ps' | 'bash' | 'sh';

const ALPHANUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** Whitelist of a fixed word. */
const FIXED_CHARS = `${ALPHANUM}._/:@+-`;
/** Whitelist of the inside of a placeholder (label, colon, type text). */
const PLACEHOLDER_CHARS = `${ALPHANUM}_:(),|.@+=/-`;
const LABEL_FIRST = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LABEL_CHARS = `${ALPHANUM}_`;
const LABEL_MAX = 32;

export type Token = { kind: 'word'; text: string } | { kind: 'placeholder'; label: string; spec: TypeSpec; prefix?: string; suffix?: string };

export interface Template {
  /** The text exactly as written and signed. */
  text: string;
  tokens: Token[];
  placeholders: number;
}

export type EntryText = { kind: 'exact'; command: string } | { kind: 'typed'; template: Template };

export type TemplateMatch = { ok: true } | { ok: false; tokenIndex?: number; rule: string };

const allIn = (text: string, allowed: string): boolean => {
  if (text.length === 0) {
    return false;
  }
  for (const c of text) if (!allowed.includes(c)) return false;
  return true;
};

/** True when the text holds an angle bracket (a typed token holds one only inside a placeholder). */
export const hasAngleBracket = (text: string): boolean => text.includes('<') || text.includes('>');

/** The start of an attempt at a placeholder: `<label:` (not `<C:\`, a drive letter of a redirection) or `<name>`, or `<:`. */
const ATTEMPT = /^(?:<[A-Za-z0-9_]+(?::(?!\\)|>)|<:)/;

/** The first space-separated word that starts a placeholder shape at some `<` (the word runs from that `<`), or undefined. */
function attemptIn(text: string): string | undefined {
  for (let open = text.indexOf('<'); open >= 0; open = text.indexOf('<', open + 1)) {
    const word = text.slice(open).split(' ')[0] as string;
    if (ATTEMPT.test(word)) {
      return word;
    }
  }
  return undefined;
}

/** The text from a `<` to the next `>` when that text holds a colon (the shape `<...:...>`, possibly with spaces), or undefined. */
function oldShapeIn(text: string): string | undefined {
  let from = 0;
  for (;;) {
    const open = text.indexOf('<', from);
    if (open < 0) {
      return undefined;
    }
    const close = text.indexOf('>', open + 1);
    if (close < 0) {
      return undefined;
    }
    if (text.slice(open + 1, close).includes(':')) {
      return text.slice(open, close + 1);
    }
    from = open + 1;
  }
}

/**
 * True when the text holds the shape `<...:...>` of a placeholder. A version 1 policy (exact entries only) must not hold one: a reader that
 * knows typed entries would otherwise read as exact what its signer may have meant as typed. This is the rule of every build that loads
 * a policy, so a new exact entry must satisfy it too.
 */
export const looksLikePlaceholder = (text: string): boolean => oldShapeIn(text) !== undefined;

/**
 * The first fragment that looks like an attempt at a placeholder (`<label:...`, `<name>`, or the `<...:...>` shape of `looksLikePlaceholder`), or
 * undefined. A text without such a fragment is exact whatever else it holds, a lone `<` or `>` included.
 */
export const placeholderShape = (text: string): string | undefined => attemptIn(text) ?? oldShapeIn(text);

const NOT_COMPLETE_HELP = 'write <label:type> (see machine admin allow --help). A command that holds this text itself cannot be allowed: it would be read as a typed parameter';

function parsePlaceholder(text: string, at: number, shell: EntryShell, prefix?: string, suffix?: string): Token {
  const where = `token ${at + 1}`;
  const notComplete = `${where} is not a complete placeholder <label:type> (a placeholder is a whole token, holds no space, and uses only letters, digits and _ : ( ) , | . @ + = / -)`;
  if (!text.startsWith('<') || !text.endsWith('>') || text.length < 2) {
    throw new TemplateError(notComplete);
  }
  const inner = text.slice(1, -1);
  if (inner.length === 0) {
    throw new TemplateError(`${where}: a placeholder needs a label and a type: <label:type>`);
  }
  if (!allIn(inner, PLACEHOLDER_CHARS)) {
    throw new TemplateError(notComplete);
  }
  const colon = inner.indexOf(':');
  if (colon < 0) {
    throw new TemplateError(`${where}: a placeholder needs a label and a type: <label:type>`);
  }
  const label = inner.slice(0, colon);
  if (label.length === 0 || label.length > LABEL_MAX || !LABEL_FIRST.includes(label[0] as string) || !allIn(label, LABEL_CHARS)) {
    throw new TemplateError(`${where}: the label must be 1 to ${LABEL_MAX} characters, start with a letter and use letters, digits and _ only`);
  }
  let spec: TypeSpec;
  try {
    spec = parseTypeSpec(inner.slice(colon + 1));
  } catch (e) {
    if (e instanceof TemplateError) {
      throw new TemplateError(`${where}: ${e.detail}`);
    }
    throw e;
  }
  if (shell === 'ps' && spec.kind === 'enum' && spec.members.some((m) => m.includes('@'))) {
    throw new TemplateError(`${where}: an entry for the ps shell cannot hold an enum member with @ (PowerShell reads it as a splat)`);
  }
  return { kind: 'placeholder', label, spec, ...(prefix === undefined ? {} : { prefix }), ...(suffix === undefined ? {} : { suffix }) };
}

function maxValueLength(spec: TypeSpec): number {
  switch (spec.kind) {
    case 'int':
      return String(spec.max).length;
    case 'duration':
      return 11;
    case 'name':
      return spec.max;
    case 'date':
      return 10;
    case 'hexid':
      return spec.n;
    case 'uuid':
      return 36;
    case 'enum':
      return Math.max(...spec.members.map((m) => m.length));
  }
}

/** Types a compound token may hold: the value is spliced into a path, so only grammars with no way to climb out of it. */
const COMPOUND_KINDS = ['date', 'name', 'int', 'hexid', 'uuid', 'enum'];
const COMPOUND_MIN_SEGMENTS = 3;

/** A compound token `prefix<label:type>suffix`: a fixed path prefix (starts with /), one placeholder, a fixed suffix. */
function parseCompoundToken(part: string, i: number, shell: EntryShell): Token {
  const where = `token ${i + 1}`;
  const open = part.indexOf('<');
  const close = part.indexOf('>', open);
  if (part.split('<').length !== 2 || part.split('>').length !== 2 || close < open) {
    throw new TemplateError(`${where} is not a complete placeholder: a token holds at most one placeholder, with fixed text around it only (prefix<label:type>suffix): write one placeholder per token or split the path`);
  }
  const prefix = part.slice(0, open);
  const suffix = part.slice(close + 1);
  if (!prefix.startsWith('/')) {
    throw new TemplateError(`${where}: a fixed text before a placeholder must start with / (a path prefix like /home/me/logs/<d:date>.log) or be a flag ending with = (--lines=<n:int(1,5)>)`);
  }
  if (!allIn(prefix, FIXED_CHARS) || (suffix.length > 0 && !allIn(suffix, FIXED_CHARS))) {
    throw new TemplateError(`${where}: the fixed text around a placeholder uses only letters, digits and . _ / : @ + - (the placeholder is a whole <label:type>)`);
  }
  if (shell !== 'sh' && shell !== 'bash') {
    throw new TemplateError(`${where}: a path prefix or suffix around a placeholder is only available for the sh or bash shell (an entry for ${shell} cannot hold it): sign it as an sh or bash entry`);
  }
  for (const [what, text] of [['prefix', prefix], ['suffix', suffix]] as const) {
    if (text.split('/').some((segment) => segment === '.' || segment === '..')) {
      throw new TemplateError(`${where}: the fixed ${what} holds a . or .. segment: write the real folder name`);
    }
  }
  if (prefix.split('/').filter((segment) => segment.length > 0).length < COMPOUND_MIN_SEGMENTS) {
    throw new TemplateError(`${where}: the fixed prefix must hold at least ${COMPOUND_MIN_SEGMENTS} segments (/home/me/logs/): a shorter root would allow too many files`);
  }
  const token = parsePlaceholder(part.slice(open, close + 1), i, shell, prefix, suffix.length > 0 ? suffix : undefined);
  if (token.kind === 'placeholder') {
    if (!COMPOUND_KINDS.includes(token.spec.kind)) {
      throw new TemplateError(`${where}: a ${token.spec.kind} placeholder cannot sit inside a path (allowed there: date, name, int, port, hexid, uuid, enum): use one of those or a whole-token placeholder`);
    }
    if (token.spec.kind === 'enum' && token.spec.members.some((m) => allIn(m, '.'))) {
      throw new TemplateError(`${where}: an enum member made only of dots (. or ..) cannot sit inside a path: remove it`);
    }
  }
  return token;
}

/** A token that holds an angle bracket: a whole placeholder, a flag prefix, `=`, then one placeholder, or a compound path token. */
function parseAngleToken(part: string, i: number, shell: EntryShell): Token {
  if (part.startsWith('<')) {
    return parsePlaceholder(part, i, shell);
  }
  if (part.startsWith('/')) {
    return parseCompoundToken(part, i, shell);
  }
  const eq = part.indexOf('=<');
  const prefix = eq < 0 ? '' : part.slice(0, eq);
  if (eq < 0 || !allIn(prefix, FIXED_CHARS) || (shell === 'ps' && prefix.includes('@'))) {
    throw new TemplateError(`token ${i + 1} is not a complete placeholder: a flag prefix is a fixed word, then =, then one complete placeholder (--lines=<n:int(1,500)>), and a path prefix must start with / (/home/me/logs/<d:date>.log)`);
  }
  return parsePlaceholder(part.slice(eq + 1), i, shell, `${prefix}=`);
}

/** Parses a typed entry. Throws a TemplateError naming the token and the fix. Use `parseEntryText` when the text may be exact. */
export function parseTemplate(text: string, shell: EntryShell): Template {
  if (text.length === 0) {
    throw new TemplateError('the entry is empty');
  }
  if (text.length > MAX_TEXT) {
    throw new TemplateError(`the entry is longer than ${MAX_TEXT} characters`);
  }
  const parts = text.split(' ');
  const tokens: Token[] = [];
  let finalLength = parts.length - 1;
  parts.forEach((part, i) => {
    const where = `token ${i + 1}`;
    if (part.length === 0) {
      throw new TemplateError(`${where} is empty: remove the double, leading or trailing space`);
    }
    if (!hasAngleBracket(part)) {
      if (!allIn(part, FIXED_CHARS)) {
        throw new TemplateError(`${where} (${JSON.stringify(part)}) is not a valid fixed word: use only letters, digits and . _ / : @ + - (a typed entry is made of fixed words and <label:type> placeholders)`);
      }
      if (shell === 'ps' && part.includes('@')) {
        throw new TemplateError(`${where}: an entry for the ps shell cannot hold @ (PowerShell reads it as a splat)`);
      }
      tokens.push({ kind: 'word', text: part });
      finalLength += part.length;
      return;
    }
    if (i === 0) {
      throw new TemplateError('the program (first word) must be a fixed word: a placeholder cannot stand for it');
    }
    const token = parseAngleToken(part, i, shell);
    tokens.push(token);
    finalLength += (token.kind === 'placeholder' ? (token.prefix?.length ?? 0) + maxValueLength(token.spec) + (token.suffix?.length ?? 0) : 0);
  });
  const placeholders = tokens.filter((t) => t.kind === 'placeholder').length;
  if (placeholders === 0) {
    throw new TemplateError('the entry holds no placeholder: write it as an exact entry (a command without any <label:type> placeholder)');
  }
  if (placeholders > MAX_PLACEHOLDERS) {
    throw new TemplateError(`an entry holds at most ${MAX_PLACEHOLDERS} placeholders (found ${placeholders})`);
  }
  if (finalLength > MAX_TEXT) {
    throw new TemplateError(`the final command line could reach ${finalLength} characters, above ${MAX_TEXT}: shorten the fixed words or the bounds`);
  }
  return { text, tokens, placeholders };
}

/**
 * The entry text of a signing request: exact when it has no placeholder shape (whatever else it holds, `2>&1`, `>` or `<` included), else it
 * must parse completely as a typed entry. A placeholder shape that is not complete is refused in plain words, it is never kept as an exact entry.
 */
export function parseEntryText(text: string, shell: EntryShell): EntryText {
  const shape = placeholderShape(text);
  if (shape === undefined) {
    return { kind: 'exact', command: text };
  }
  try {
    return { kind: 'typed', template: parseTemplate(text, shell) };
  } catch (e) {
    if (!(e instanceof TemplateError)) {
      throw e;
    }
    const words = text.split(' ');
    // An incomplete placeholder wins over any other cause: it is what the owner meant as a placeholder.
    for (let i = 1; i < words.length; i++) {
      const word = words[i] as string;
      if (attemptIn(word) === undefined) {
        continue;
      }
      try {
        parseAngleToken(word, i, shell);
      } catch (inner) {
        if (inner instanceof TemplateError) {
          throw new TemplateError(`the text ${word} looks like a typed parameter but is not complete: ${NOT_COMPLETE_HELP} (${inner.detail})`);
        }
        throw inner;
      }
    }
    // No placeholder shape inside one word (a shape that spans words, `<C:\a >out`): nothing to fix inside a word.
    if (!words.some((w) => attemptIn(w) !== undefined)) {
      throw new TemplateError(`the text ${shape} looks like a typed parameter but is not complete: ${NOT_COMPLETE_HELP}`);
    }
    // Every placeholder is complete: another word cannot be part of a typed entry. A word with a lone angle bracket (`2>&1`, `>`) is named as such.
    const stray = words.findIndex((w) => attemptIn(w) === undefined && w.length > 0 && !allIn(w, FIXED_CHARS));
    const cause = stray < 0 ? e.detail : `token ${stray + 1} (${JSON.stringify(words[stray])}) is not a valid fixed word: use only letters, digits and . _ / : @ + -`;
    throw new TemplateError(`${cause}. A typed entry holds only fixed words and <label:type> placeholders (see machine admin allow --help): remove the other text, or allow the exact command without any <label:type> placeholder`);
  }
}

/** The text that identifies an entry whatever its labels: used for duplicate detection and renewal. */
export function canonicalEntry(shell: EntryShell, entry: EntryText): string {
  if (entry.kind === 'exact') {
    return `${shell}\u0000exact\u0000${entry.command}`;
  }
  const body = entry.template.tokens.map((t) => (t.kind === 'word' ? t.text : `${t.prefix ?? ''}<:${canonicalType(t.spec)}>${t.suffix ?? ''}`)).join(' ');
  return `${shell}\u0000typed\u0000${body}`;
}

/** Matches a command line against a template: same token count, fixed words equal, each value valid for its type. The refusal names the token and the rule only. */
export function matchTemplate(template: Template, command: string, platform: Platform): TemplateMatch {
  const parts = command.split(' ');
  if (parts.length !== template.tokens.length) {
    return { ok: false, rule: `the command has ${parts.length} word(s), the entry has ${template.tokens.length}` };
  }
  for (let i = 0; i < parts.length; i++) {
    const token = template.tokens[i] as Token;
    const part = parts[i] as string;
    if (token.kind === 'word') {
      if (part !== token.text) {
        return { ok: false, tokenIndex: i + 1, rule: 'fixed word differs' };
      }
      continue;
    }
    let value = part;
    const prefix = token.prefix ?? '';
    const suffix = token.suffix ?? '';
    // Prefix and suffix must not overlap: the value is what lies strictly between them.
    if (part.length < prefix.length + suffix.length || !part.startsWith(prefix) || !part.endsWith(suffix)) {
      return { ok: false, tokenIndex: i + 1, rule: token.prefix === undefined ? 'fixed text differs' : 'fixed prefix or suffix differs' };
    }
    value = part.slice(prefix.length, part.length - suffix.length);
    const check = checkValue(token.spec, value, platform);
    if (!check.ok) {
      return { ok: false, tokenIndex: i + 1, rule: check.rule };
    }
  }
  return { ok: true };
}

/** Two accepted and two refused command lines, built from the samples of each type and confirmed by `matchTemplate` (the validator of the target). */
export function templateExamples(template: Template, platform: Platform): { accepted: string[]; refused: string[] } {
  const samples = template.tokens.map((t) => (t.kind === 'placeholder' ? sampleValues(t.spec, platform) : undefined));
  const slots = samples.flatMap((s, i) => (s === undefined ? [] : [i]));
  // `valueAt(i)` is the value written at placeholder `i`, or undefined when the type has no such sample.
  const build = (valueAt: (i: number) => string | undefined): string | undefined => {
    const out: string[] = [];
    for (let i = 0; i < template.tokens.length; i++) {
      const token = template.tokens[i] as Token;
      if (token.kind === 'word') {
        out.push(token.text);
        continue;
      }
      const value = valueAt(i);
      if (value === undefined) {
        return undefined;
      }
      out.push(`${token.prefix ?? ''}${value}${token.suffix ?? ''}`);
    }
    return out.join(' ');
  };
  const sample = (i: number) => samples[i] as { accepted: string[]; refused: string[] };
  const accepted = [0, 1].map((k) => build((i) => sample(i).accepted[k] ?? sample(i).accepted[0]));
  const first = slots[0] as number;
  const last = slots[slots.length - 1] as number;
  // One refused value at a time, every other placeholder keeps an accepted value: the line fails for exactly one reason.
  const refusedAt = (at: number, k: number) => build((i) => (i === at ? sample(i).refused[k] : sample(i).accepted[0]));
  const refused = [refusedAt(first, 0), first === last ? refusedAt(first, 1) : refusedAt(last, 0)];
  const keep = (lines: Array<string | undefined>, wanted: boolean): string[] => [...new Set(lines.filter((l): l is string => l !== undefined))].filter((l) => matchTemplate(template, l, platform).ok === wanted).slice(0, 2);
  return { accepted: keep(accepted, true), refused: keep(refused, false) };
}
