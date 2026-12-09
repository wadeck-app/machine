import { decodeBase64urlStrict } from '../base64url.js';
import { canonicalize, type Json } from '../canonical.js';
import { MAX_DOCUMENT_BYTES } from '../documents.js';
import { BodyProblem, assertBodyForDomain } from './bodies.js';
import { SIGNER_DOMAINS, isSignerDomain, type SignerDomain } from './domains.js';
import { KEEP_PRESETS, type KeepChoice } from './keepTiming.js';

// The strict, versioned messages a page sends to the signer extension (spec browser-signer-extension.md section 5, with the corrections of section 16).
// Pure: the router of the extension calls `parsePageMessage` on whatever arrives and answers `refusalReply` when it says no. Nothing here trusts the
// sender: the origin check and the click belong to the extension.

export const SIGNER_PROTOCOL_VERSION = 1;
/** The same cap as one relay document (decision 222-era checkPolicySize): the canonical body of a `sign` message. */
export const MAX_BODY_BYTES = MAX_DOCUMENT_BYTES;
export const MAX_LABEL_LENGTH = 80;
const MAX_DEPTH = 16;

/** The choices of "Keep unlocked for" a page may name (same values as the key chip): derived from the presets of keepTiming.ts, the one source. */
export const KEEP_CHOICES: readonly KeepChoice[] = KEEP_PRESETS.map(p => p.value);
export type { KeepChoice };

export const MESSAGE_TYPES = ['status', 'pair', 'sign', 'lock', 'setKeepUnlocked'] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

export interface StatusPageMessage {
  v: 1;
  type: 'status';
}
export interface LockPageMessage {
  v: 1;
  type: 'lock';
}
export interface SetKeepUnlockedPageMessage {
  v: 1;
  type: 'setKeepUnlocked';
  keep: KeepChoice;
}
export interface PairPageMessage {
  v: 1;
  type: 'pair';
  adminKeyId: string;
  adminPublicKey: string;
}
export interface SignPageMessage {
  v: 1;
  type: 'sign';
  domain: SignerDomain;
  /** Plain JSON, validated for the domain. The extension signs exactly its canonical form. */
  body: Record<string, Json>;
  adminKeyId: string;
  /** Text of the page, shown apart as "from the page, untrusted" (M3). Never part of the summary. */
  label?: string;
}
export type PageMessage = StatusPageMessage | LockPageMessage | SetKeepUnlockedPageMessage | PairPageMessage | SignPageMessage;

export type RefusalCode =
  | 'bad-message'
  | 'bad-version'
  | 'unknown-type'
  | 'unknown-field'
  | 'missing-field'
  | 'wrong-type'
  | 'too-large'
  | 'unknown-domain'
  | 'bad-body'
  | 'key-mismatch';

export interface MessageRefusal {
  ok: false;
  code: RefusalCode;
  /** The field the page must fix (`body.limit`, `domain`, `message` for the whole message). */
  field: string;
  /** Names the field and the fix. Never repeats a value of the page beyond a short, escaped excerpt. */
  message: string;
}
export type ParsedMessage = { ok: true; message: PageMessage } | MessageRefusal;

// ---- what the extension answers

export interface StatusReply {
  v: 1;
  paired: boolean;
  signOnlyWithExtension: boolean;
  /** Locked or unlocked only: the expiry is not given to the page (review M4). */
  unlocked: boolean;
  keep: KeepChoice;
  keyId: string | null;
  extVersion: string;
}

export type SignRefusalCode = RefusalCode | 'declined' | 'busy' | 'origin-not-allowed' | 'not-paired' | 'wrong-key' | 'internal';
export type SignReply = { ok: true; signed: { body: Record<string, Json>; signature: string } } | { ok: false; code: SignRefusalCode; message: string };

/** The answer to a message that did not parse: the same code and message, no body, no echo. */
export function refusalReply(refusal: MessageRefusal): { ok: false; code: RefusalCode; field: string; message: string } {
  return { ok: false, code: refusal.code, field: refusal.field, message: refusal.message };
}

// ---- parsing

const KEY_ID = /^[0-9a-f]{32}$/;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

const refuse = (code: RefusalCode, field: string, message: string): MessageRefusal => ({ ok: false, code, field: field.length > 120 ? `${field.slice(0, 117)}...` : field, message });

/** A short, escaped excerpt of a value of the page, safe to put in a message. */
function excerpt(value: unknown): string {
  const text = typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : `a ${value === null ? 'null' : typeof value}`;
  const shown = text.length > 40 ? `${text.slice(0, 37)}...` : text;
  return JSON.stringify(shown).replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

const FIELDS: Record<MessageType, readonly string[]> = {
  status: ['v', 'type'],
  lock: ['v', 'type'],
  setKeepUnlocked: ['v', 'type', 'keep'],
  pair: ['v', 'type', 'adminKeyId', 'adminPublicKey'],
  sign: ['v', 'type', 'domain', 'body', 'adminKeyId', 'label'],
};
const OPTIONAL: Record<MessageType, readonly string[]> = { status: [], lock: [], setKeepUnlocked: [], pair: [], sign: ['label'] };

function checkFields(raw: Record<string, unknown>, type: MessageType): MessageRefusal | undefined {
  for (const key of Object.keys(raw)) {
    if (!FIELDS[type].includes(key)) {
      return refuse('unknown-field', key, `unknown field ${excerpt(key)} in a "${type}" message: remove it (a "${type}" message holds ${FIELDS[type].filter(f => f !== 'v' && f !== 'type').join(', ') || 'no field'} besides v and type)`);
    }
  }
  for (const key of FIELDS[type]) {
    if (!(key in raw) && !OPTIONAL[type].includes(key)) {
      return refuse('missing-field', key, `"${key}" is missing from the "${type}" message: add it`);
    }
  }
  return undefined;
}

function checkKeyId(field: string, value: unknown): MessageRefusal | undefined {
  if (typeof value !== 'string' || !KEY_ID.test(value)) return refuse('wrong-type', field, `${field} must be the key id: 32 lowercase hex characters (machine status prints it)`);
  return undefined;
}

type Walk = { bytes: number };

/** Plain JSON only, bounded in depth and size, with the path of the first problem. */
function walkBody(value: unknown, path: string, depth: number, state: Walk): MessageRefusal | undefined {
  if (depth > MAX_DEPTH) return refuse('too-large', path, `${path} is nested deeper than ${MAX_DEPTH} levels: no signed document is that deep, send plain JSON`);
  state.bytes += 1;
  if (state.bytes > 2 * MAX_BODY_BYTES) return refuse('too-large', 'body', `the body is above ${MAX_BODY_BYTES} bytes (64 KiB): remove entries, or split the change into several documents`);
  switch (typeof value) {
    case 'boolean':
      return undefined;
    case 'string':
      state.bytes += value.length;
      return undefined;
    case 'number':
      if (!Number.isSafeInteger(value)) return refuse('wrong-type', path, `${path} must be a whole number (a safe integer); fractions, NaN and Infinity are never signed: round it before sending`);
      return undefined;
    case 'undefined':
      return refuse('wrong-type', path, `${path} is undefined: remove the key or give it a value`);
    case 'object':
      break;
    default:
      return refuse('wrong-type', path, `${path} is a ${typeof value}, which cannot be signed: send plain JSON`);
  }
  if (value === null) return undefined;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const problem = walkBody(value[i], `${path}[${i}]`, depth + 1, state);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return refuse('wrong-type', path, `${path} is not a plain JSON object: convert it to plain data before sending`);
  for (const key of Object.keys(value)) {
    if (key === '__proto__') return refuse('wrong-type', `${path}.__proto__`, `${path} has a "__proto__" key, which is refused: remove it`);
    state.bytes += key.length;
    const problem = walkBody((value as Record<string, unknown>)[key], `${path}.${key}`, depth + 1, state);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

function parseSign(raw: Record<string, unknown>): ParsedMessage {
  const domain = raw.domain;
  if (typeof domain !== 'string') return refuse('wrong-type', 'domain', `domain must be text: one of ${SIGNER_DOMAINS.join(', ')}`);
  if (!isSignerDomain(domain)) {
    return refuse('unknown-domain', 'domain', `domain ${excerpt(domain)} is not signed by this extension: the 7 domains are ${SIGNER_DOMAINS.join(', ')} (there is no raw-sign)`);
  }
  const badKey = checkKeyId('adminKeyId', raw.adminKeyId);
  if (badKey !== undefined) return badKey;
  if ('label' in raw) {
    const label = raw.label;
    if (typeof label !== 'string') return refuse('wrong-type', 'label', 'label must be text (1 to 80 printable ASCII characters), or omitted');
    if (label.length === 0) return refuse('wrong-type', 'label', `label is empty: write 1 to ${MAX_LABEL_LENGTH} printable ASCII characters, or omit it`);
    if (label.length > MAX_LABEL_LENGTH) return refuse('too-large', 'label', `label is ${label.length} characters, the limit is ${MAX_LABEL_LENGTH}: shorten it`);
    if (!PRINTABLE_ASCII.test(label)) return refuse('wrong-type', 'label', 'label must use printable ASCII only (no control or non-ASCII characters): rewrite it');
  }
  const body = raw.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return refuse('wrong-type', 'body', 'body must be a plain JSON object (the unsigned document of the domain)');
  const problem = walkBody(body, 'body', 0, { bytes: 0 });
  if (problem !== undefined) return problem;
  const size = new TextEncoder().encode(canonicalize(body as Json)).length;
  if (size > MAX_BODY_BYTES) {
    return refuse('too-large', 'body', `the body is ${size} bytes once canonical, above the limit of ${MAX_BODY_BYTES} (64 KiB): remove entries, or split the change into several documents`);
  }
  try {
    assertBodyForDomain(domain, body);
  } catch (e) {
    const field = e instanceof BodyProblem ? e.field : 'body';
    return refuse('bad-body', field, `${field}: ${(e as Error).message}`);
  }
  const bodyKey = (body as { adminKeyId?: unknown }).adminKeyId;
  if (bodyKey !== undefined && bodyKey !== raw.adminKeyId) {
    return refuse('key-mismatch', 'adminKeyId', 'adminKeyId differs from body.adminKeyId: the document names another admin key than the one the page asks to sign with; rebuild the body with the key id of this machine');
  }
  const message: SignPageMessage = { v: 1, type: 'sign', domain, body: body as Record<string, Json>, adminKeyId: raw.adminKeyId as string };
  if ('label' in raw) message.label = raw.label as string;
  return { ok: true, message };
}

/** The only door of a page message into the extension. `raw` is whatever `onMessageExternal` delivered. */
export function parsePageMessage(raw: unknown): ParsedMessage {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return refuse('bad-message', 'message', 'the message must be an object { v: 1, type, ... }: send an object, not text, a list or null');
  }
  const m = raw as Record<string, unknown>;
  if (!('v' in m)) return refuse('missing-field', 'v', `"v" is missing: send v: ${SIGNER_PROTOCOL_VERSION} (the version of this message format)`);
  if (m.v !== SIGNER_PROTOCOL_VERSION) {
    return refuse('bad-version', 'v', `v must be the number ${SIGNER_PROTOCOL_VERSION} (got ${excerpt(m.v)}): update the extension or the module so that both speak version ${SIGNER_PROTOCOL_VERSION}`);
  }
  if (!('type' in m)) return refuse('missing-field', 'type', `"type" is missing: one of ${MESSAGE_TYPES.join(', ')}`);
  if (typeof m.type !== 'string') return refuse('wrong-type', 'type', `type must be text: one of ${MESSAGE_TYPES.join(', ')}`);
  if (!(MESSAGE_TYPES as readonly string[]).includes(m.type)) {
    return refuse('unknown-type', 'type', `type ${excerpt(m.type)} is not known: the types are ${MESSAGE_TYPES.join(', ')} (there is no raw-sign: only the 7 documents of the signing domains)`);
  }
  const type = m.type as MessageType;
  const fieldProblem = checkFields(m, type);
  if (fieldProblem !== undefined) return fieldProblem;
  switch (type) {
    case 'status':
      return { ok: true, message: { v: 1, type: 'status' } };
    case 'lock':
      return { ok: true, message: { v: 1, type: 'lock' } };
    case 'setKeepUnlocked': {
      if (typeof m.keep !== 'string' || !(KEEP_CHOICES as readonly string[]).includes(m.keep)) {
        return refuse('wrong-type', 'keep', `keep must be text, one of ${KEEP_CHOICES.slice(0, -1).join(', ')} or ask (minutes, or ask every time)`);
      }
      return { ok: true, message: { v: 1, type: 'setKeepUnlocked', keep: m.keep as KeepChoice } };
    }
    case 'pair': {
      const badId = checkKeyId('adminKeyId', m.adminKeyId);
      if (badId !== undefined) return badId;
      try {
        if (typeof m.adminPublicKey !== 'string') throw new Error('not text');
        decodeBase64urlStrict(m.adminPublicKey, 32, 'public key');
      } catch {
        return refuse('wrong-type', 'adminPublicKey', 'adminPublicKey must be the 32-byte public key as unpadded base64url text (43 characters)');
      }
      return { ok: true, message: { v: 1, type: 'pair', adminKeyId: m.adminKeyId as string, adminPublicKey: m.adminPublicKey as string } };
    }
    case 'sign':
      return parseSign(m);
  }
}
