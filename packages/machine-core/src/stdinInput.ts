import { createHash } from 'node:crypto';
import { INPUT_CHAR_NAMES, INPUT_DEFAULT_MAX_BYTES, INPUT_MAX_BYTES_CEILING, type InputCharName, type InputDeclaration } from './inputDeclaration.js';
import { checkFields, fieldProblem, isFieldKey, type FieldCause } from './inputFields.js';

// The payload a caller sends on stdin and what the target accepts of it (stdin-input.md, decision 114). Pure functions on bytes: no I/O.
// The payload is DATA: it is validated here and then written to the pipe of the spawned process, nowhere else (R1).

/** Nesting of a JSON payload: the root container is depth 1. */
export const INPUT_MAX_JSON_DEPTH = 32;
/** What `machine requests` and the Allow dialog show of a held payload (T-42): the first 4 KiB, then the size and the hash. */
export const INPUT_DISPLAY_BYTES = 4096;

export type InputRefusal = 'input-too-large' | 'input-chars' | 'input-format';
/** `cause` and `key`: a payload outside the closed field list of its declaration. */
export type InputCheck = { ok: true } | { ok: false; reason: InputRefusal; message: string; cause?: FieldCause; key?: string };

/** The size and the SHA-256 of the payload (lowercase hex): what the signed request carries (R3) and what the audit log keeps (R4). */
export function inputDigest(payload: Uint8Array): { bytes: number; sha256: string } {
  return { bytes: payload.length, sha256: createHash('sha256').update(payload).digest('hex') };
}

const PUNCT = new Set('.,:!?-_()');
const JSON_STRUCTURE = new Set('{}[]":,\\/');
const EXPLICIT: Record<string, string> = {
  slash: '/',
  backslash: '\\',
  dquote: '"',
  squote: "'",
  backquote: '`',
  semicolon: ';',
  ampersand: '&',
  pipe: '|',
  dollar: '$',
  lt: '<',
  gt: '>',
  at: '@',
  hash: '#',
  percent: '%',
  star: '*',
  plus: '+',
  equal: '=',
  tilde: '~',
  caret: '^',
  'brace-open': '{',
  'brace-close': '}',
  'bracket-open': '[',
  'bracket-close': ']',
};
const NAME_OF_CHAR = new Map(Object.entries(EXPLICIT).map(([name, ch]) => [ch, name]));
const LETTER = /^[\p{L}\p{M}]$/u;
const CONTROL = /^\p{Cc}$/u;

/** Bidirectional controls: they make text read in another order than it is stored (T-42). */
function isBidi(cp: number): boolean {
  return cp === 0x061c || cp === 0x200e || cp === 0x200f || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
}

/** Refused whatever the union: NUL and every other control character except the line feed, and the bidi controls. */
const alwaysRefused = (ch: string): boolean => (CONTROL.test(ch) && ch !== '\n') || isBidi(ch.codePointAt(0) as number);

function allowedBy(ch: string, union: ReadonlySet<InputCharName>): boolean {
  if (union.has('utf8-text')) {
    return true;
  }
  if (union.has('letters') && LETTER.test(ch)) {
    return true;
  }
  if (union.has('digits') && ch >= '0' && ch <= '9') {
    return true;
  }
  if (union.has('space') && (ch === ' ' || ch === '\n')) {
    return true;
  }
  if (union.has('punct') && PUNCT.has(ch)) {
    return true;
  }
  if (union.has('json') && JSON_STRUCTURE.has(ch)) {
    return true;
  }
  const name = NAME_OF_CHAR.get(ch);
  return name !== undefined && union.has(name as InputCharName);
}

/** The family that would allow a character, written for the fix of a refusal. */
function familyFor(ch: string): string {
  if (LETTER.test(ch)) {
    return 'letters';
  }
  if (ch >= '0' && ch <= '9') {
    return 'digits';
  }
  if (ch === ' ' || ch === '\n') {
    return 'space';
  }
  if (PUNCT.has(ch)) {
    return 'punct';
  }
  return NAME_OF_CHAR.get(ch) ?? 'utf8-text';
}

const hex4 = (cp: number): string => cp.toString(16).toUpperCase().padStart(4, '0');

/** Nesting, duplicate keys and prototype-pollution keys of a JSON text, found WITHOUT building the value (a bomb never reaches the parser). Lenient on grammar: JSON.parse judges that. */
function scanJson(text: string): { problem: string; duplicate?: string } | undefined {
  const stack: Array<{ object: boolean; keys: Set<string>; expectKey: boolean }> = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        j += text[j] === '\\' ? 2 : 1;
      }
      if (j >= text.length) {
        return undefined;
      }
      const top = stack[stack.length - 1];
      if (top !== undefined && top.object && top.expectKey) {
        let key: unknown;
        try {
          key = JSON.parse(text.slice(i, j + 1));
        } catch {
          return undefined;
        }
        if (typeof key === 'string') {
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            return { problem: `the key ${JSON.stringify(key)} is refused at any depth (prototype pollution of a receiving JavaScript command)` };
          }
          if (top.keys.has(key)) {
            // Fixed text: the key is payload content and never goes into a message (R4). `duplicate` is named only with a field list.
            return { problem: `a key appears twice in one object at depth ${stack.length} (parsers disagree on which one counts)`, duplicate: key };
          }
          top.keys.add(key);
        }
        top.expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (c === '{' || c === '[') {
      stack.push({ object: c === '{', keys: new Set(), expectKey: c === '{' });
      if (stack.length > INPUT_MAX_JSON_DEPTH) {
        return { problem: `the nesting is deeper than ${INPUT_MAX_JSON_DEPTH} levels` };
      }
    } else if (c === '}' || c === ']') {
      stack.pop();
    } else if (c === ',') {
      const top = stack[stack.length - 1];
      if (top !== undefined && top.object) {
        top.expectKey = true;
      }
    }
    i += 1;
  }
  return undefined;
}

/** The offset a JSON.parse error reports (UTF-16 units), or undefined when there is none or it is not inside the text. Never returns any part of the message. */
function jsonErrorPosition(error: unknown, length: number): number | undefined {
  const m = /\bin JSON at position (\d{1,9})\b/.exec((error as Error).message ?? '');
  if (m === null) {
    return undefined;
  }
  const n = Number(m[1]);
  return n <= length ? n : undefined;
}

/**
 * What an entry that declares an input accepts (target check 2 and 3 of the spec): the size, UTF-8, the whitelist union, then the format. The
 * hash is the caller's of this function (it compares it with the signed one before). Messages never print the payload: a character is named by
 * its code point and its place.
 */
export function checkInputPayload(payload: Uint8Array, declaration: InputDeclaration): InputCheck {
  if (payload.length > declaration.maxBytes) {
    return { ok: false, reason: 'input-too-large', message: `the input is ${payload.length} bytes and this command accepts at most ${declaration.maxBytes} bytes: send less, or ask the owner of the machine to raise it (machine admin allow ... --stdin-max)` };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(payload);
  } catch {
    return { ok: false, reason: 'input-format', message: 'the input is not valid UTF-8: send text encoded as UTF-8' };
  }
  const union = new Set<InputCharName>(declaration.chars);
  let position = 0;
  for (const ch of text) {
    position += 1;
    const cp = ch.codePointAt(0) as number;
    if (alwaysRefused(ch)) {
      return { ok: false, reason: 'input-chars', message: `the input holds the character U+${hex4(cp)} at position ${position}, which is never accepted (NUL and other control characters except the line feed, and bidirectional controls): remove it` };
    }
    if (!allowedBy(ch, union)) {
      return {
        ok: false,
        reason: 'input-chars',
        message: `the input holds the character U+${hex4(cp)} at position ${position}, which this command does not accept: remove it, or ask the owner of the machine to allow the family "${familyFor(ch)}" (machine admin allow ... --stdin-chars; the families, and utf8-text for any text, are listed by \`machine admin allow --help\`)`,
      };
    }
  }
  if (declaration.format === 'json') {
    const scanned = scanJson(text);
    if (scanned !== undefined) {
      if (scanned.duplicate !== undefined && declaration.fields !== undefined) {
        return { ok: false, reason: 'input-format', ...fieldProblem('duplicate', isFieldKey(scanned.duplicate) ? scanned.duplicate : undefined) };
      }
      return { ok: false, reason: 'input-format', message: `the input is refused as JSON: ${scanned.problem}` };
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (e) {
      // The message of the parser may quote an excerpt of the payload: only a number taken from it is kept (R4).
      const position = jsonErrorPosition(e, text.length);
      return { ok: false, reason: 'input-format', message: `the input is not valid JSON${position === undefined ? '' : ` (position ${position})`}: fix the syntax (strict JSON: double quotes, no trailing comma, no comment)` };
    }
    const outside = declaration.fields === undefined ? undefined : checkFields(value, declaration.fields);
    if (outside !== undefined) {
      return { ok: false, reason: 'input-format', ...outside };
    }
  }
  return { ok: true };
}

/** A call with no payload at all: refused when the field list of the declaration requires a field. */
export function checkAbsentInput(declaration: InputDeclaration): InputCheck {
  const required = declaration.fields?.find((f) => f.optional !== true);
  return required === undefined ? { ok: true } : { ok: false, reason: 'input-format', ...fieldProblem('missing', required.key) };
}

export interface DisplayedInput {
  /** Escaped, at most `limit` bytes of the payload. */
  text: string;
  bytes: number;
  sha256: string;
  /** More bytes follow what is shown. */
  cut: boolean;
}

/**
 * A payload shown to a person (T-42): control characters and bidi marks become escapes, a backslash is doubled, bytes that are not UTF-8 are
 * `\xNN`. Never interpreted, never decoded lossily.
 */
export function displayInput(payload: Uint8Array, limit: number = INPUT_DISPLAY_BYTES): DisplayedInput {
  const digest = inputDigest(payload);
  let out = '';
  let used = 0;
  let cut = false;
  let text: string | undefined;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(payload);
  } catch {
    text = undefined;
  }
  const esc = (ch: string): string => {
    const cp = ch.codePointAt(0) as number;
    if (ch === '\\') {
      return '\\\\';
    }
    if (ch === '\n') {
      return '\\n';
    }
    if (CONTROL.test(ch) || isBidi(cp) || cp === 0xfeff) {
      return `\\u${cp.toString(16).padStart(4, '0')}`;
    }
    return ch;
  };
  if (text !== undefined) {
    for (const ch of text) {
      const size = Buffer.byteLength(ch, 'utf8');
      if (used + size > limit) {
        cut = true;
        break;
      }
      used += size;
      out += esc(ch);
    }
  } else {
    for (const byte of payload) {
      if (used + 1 > limit) {
        cut = true;
        break;
      }
      used += 1;
      out += byte >= 0x20 && byte < 0x7f ? esc(String.fromCharCode(byte)) : `\\x${byte.toString(16).padStart(2, '0')}`;
    }
  }
  return { text: out, ...digest, cut };
}

const sizeText = (bytes: number): string => (bytes % 1024 === 0 ? `${bytes / 1024} KiB` : `${bytes} bytes`);

/**
 * The flags of `machine admin allow` that say a declaration, built from the declaration VERBATIM (D-stdin-caller-declared: the rule the caller declared, never derived
 * from a payload). `--stdin-max` only when it is not the default; in k when it is a whole number of KiB.
 * Throws for a field list: no flag says one, and flags without it would allow more than declared.
 */
export function declarationFlags(d: InputDeclaration): string {
  if (d.fields !== undefined) {
    throw new Error('a stdin declaration with a field list has no command line flags: sign it from the Requests page, or from a manifest (machine batch-allow) that declares the fields');
  }
  const max = d.maxBytes === INPUT_DEFAULT_MAX_BYTES ? '' : ` --stdin-max ${d.maxBytes % 1024 === 0 ? `${d.maxBytes / 1024}k` : String(d.maxBytes)}`;
  return `--stdin ${d.format}${max} --stdin-chars ${d.chars.join('+')}`;
}

/**
 * Why the declaration of a caller is not inside the declaration of the entry that allows the command (undefined when it is): same format, at most the entry's maximum,
 * every family allowed by the entry (`utf8-text` of the entry allows them all). The text names families and sizes, never a payload.
 * Field lists are not compared: the payload itself is checked against the list of the entry (checkInputPayload), whatever the caller declared.
 */
export function declarationCoverProblem(entry: InputDeclaration, declared: InputDeclaration): string | undefined {
  if (entry.format !== declared.format) {
    return `the declared format is ${declared.format} but the entry accepts ${entry.format}`;
  }
  if (declared.maxBytes > entry.maxBytes) {
    return `the declared maximum is ${sizeText(declared.maxBytes)} but the entry accepts at most ${sizeText(entry.maxBytes)}`;
  }
  if (!entry.chars.includes('utf8-text')) {
    const outside = declared.chars.filter((c) => !entry.chars.includes(c));
    if (outside.length > 0) {
      return `the declared families ${outside.join('+')} are not allowed by the entry (it allows ${entry.chars.join('+')})`;
    }
  }
  return undefined;
}
