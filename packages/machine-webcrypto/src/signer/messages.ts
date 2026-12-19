import type { SignedRegistration } from '@wadeck-app/machine-core';
import { assertAliasesBody, type SignedAliases } from '../aliases.js';
import { decodeBase64urlStrict } from '../base64url.js';
import { canonicalize, type Json } from '../canonical.js';
import { MAX_DOCUMENT_BYTES, assertRegistrationBody } from '../documents.js';
import { assertNoticeRecipientsBody, type SignedNoticeRecipients } from '../noticeRecipients.js';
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
/** The encrypted admin key file of a pair message (a real one is about 400 bytes). */
export const MAX_KEY_FILE_CHARS = 64 * 1024;
const MAX_DEPTH = 16;

/** The choices of "Keep unlocked for" a page may name (same values as the key chip): derived from the presets of keepTiming.ts, the one source. */
export const KEEP_CHOICES: readonly KeepChoice[] = KEEP_PRESETS.map(p => p.value);
export type { KeepChoice };

/** At most this many OTHER machines in one `distribute` message (every one is on the summary, none hidden): beyond it the command line does the job. */
export const MAX_DISTRIBUTE_PEERS = 40;
/** The canonical size of the data of one `distribute` message (registrations, lists), without the label. */
export const MAX_DISTRIBUTE_BYTES = 2 * MAX_BODY_BYTES;

// `approve-candidacy` and `distribute` (E4, spec section 17.2 and 17.4): the two operations that derive pair secrets from the admin key. They are added to protocol
// version 1: the protocol has never been released (no extension of another build exists), and an older extension answers `unknown-type` with the list of types it knows.
export const MESSAGE_TYPES = ['status', 'pair', 'sign', 'lock', 'setKeepUnlocked', 'approve-candidacy', 'distribute'] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

/** A machine as the approval names it: the page cannot add a field. */
export interface MachineIdentityInput {
  uuid: string;
  name: string;
  identityPublicKey: string;
}
export interface ApproveCandidacyPageMessage {
  v: 1;
  type: 'approve-candidacy';
  adminKeyId: string;
  /** The candidacy as the relay listed it; `random` is 16 bytes, unpadded base64url. */
  candidate: MachineIdentityInput & { random: string };
  /** The machine that holds the admin key; null when it has no identity. */
  adminMachine: MachineIdentityInput | null;
  /** Text of the page, shown apart as "from the page, untrusted". Never part of the summary. */
  label?: string;
}
export interface DistributePageMessage {
  v: 1;
  type: 'distribute';
  adminKeyId: string;
  adminUuid: string;
  /** The registration of the machine being told about (signed by the admin key: the extension checks it). */
  subject: SignedRegistration;
  /** The registrations of the OTHER trusted peers (each signed by the admin key: the extension checks them). */
  others: SignedRegistration[];
  noticeRecipients: SignedNoticeRecipients | null;
  aliases: SignedAliases | null;
  /** Also give the subject its own registration (a rename). */
  selfRegistration: boolean;
  label?: string;
}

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
  /** The ENCRYPTED admin key file, as on disk (same exposure as the file on this machine). The extension checks it without the passphrase: its public key must give `adminKeyId` and equal `adminPublicKey`. */
  keyFile?: string;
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
export type PageMessage = StatusPageMessage | LockPageMessage | SetKeepUnlockedPageMessage | PairPageMessage | SignPageMessage | ApproveCandidacyPageMessage | DistributePageMessage;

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
  | 'key-mismatch'
  | 'bad-signature';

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
  /** The version of the extension build (CalVer, see extensionVersion.ts). Optional: a build older than the version check does not send it. */
  extVersion?: string;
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
  pair: ['v', 'type', 'adminKeyId', 'adminPublicKey', 'keyFile'],
  sign: ['v', 'type', 'domain', 'body', 'adminKeyId', 'label'],
  'approve-candidacy': ['v', 'type', 'adminKeyId', 'candidate', 'adminMachine', 'label'],
  distribute: ['v', 'type', 'adminKeyId', 'adminUuid', 'subject', 'others', 'noticeRecipients', 'aliases', 'selfRegistration', 'label'],
};
const OPTIONAL: Record<MessageType, readonly string[]> = { status: [], lock: [], setKeepUnlocked: [], pair: ['keyFile'], sign: ['label'], 'approve-candidacy': ['label'], distribute: ['label'] };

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

function checkLabel(raw: Record<string, unknown>): MessageRefusal | undefined {
  if (!('label' in raw)) return undefined;
  const label = raw.label;
  if (typeof label !== 'string') return refuse('wrong-type', 'label', 'label must be text (1 to 80 printable ASCII characters), or omitted');
  if (label.length === 0) return refuse('wrong-type', 'label', `label is empty: write 1 to ${MAX_LABEL_LENGTH} printable ASCII characters, or omit it`);
  if (label.length > MAX_LABEL_LENGTH) return refuse('too-large', 'label', `label is ${label.length} characters, the limit is ${MAX_LABEL_LENGTH}: shorten it`);
  if (!PRINTABLE_ASCII.test(label)) return refuse('wrong-type', 'label', 'label must use printable ASCII only (no control or non-ASCII characters): rewrite it');
  return undefined;
}

// ---- E4: approve-candidacy and distribute

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkUuid(path: string, value: unknown): MessageRefusal | undefined {
  if (typeof value !== 'string' || !UUID_V4.test(value)) return refuse('wrong-type', path, `${path} must be a lowercase version 4 UUID (machine status prints it)`);
  return undefined;
}

/** An object with exactly these fields (a name the page invents is refused, never ignored). */
function checkShape(path: string, value: unknown, fields: readonly string[]): MessageRefusal | undefined {
  if (!isPlainObject(value)) return refuse('wrong-type', path, `${path} must be an object with ${fields.join(', ')}`);
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) return refuse('unknown-field', `${path}.${key}`, `unknown field ${path}.${key} (${excerpt(key)}): remove it (${path} holds ${fields.join(', ')})`);
  }
  for (const key of fields) {
    if (!(key in value)) return refuse('missing-field', `${path}.${key}`, `${path}.${key} is missing: add it`);
  }
  return undefined;
}

function checkPublicKey(path: string, value: unknown): MessageRefusal | undefined {
  try {
    if (typeof value !== 'string') throw new Error('not text');
    decodeBase64urlStrict(value, 32, 'public key');
    return undefined;
  } catch {
    return refuse('wrong-type', path, `${path} must be the 32-byte public key as unpadded base64url text (43 characters)`);
  }
}

function checkMachine(path: string, value: unknown, withRandom: boolean): MessageRefusal | undefined {
  const shape = checkShape(path, value, withRandom ? ['uuid', 'name', 'identityPublicKey', 'random'] : ['uuid', 'name', 'identityPublicKey']);
  if (shape !== undefined) return shape;
  const m = value as Record<string, unknown>;
  const badUuid = checkUuid(`${path}.uuid`, m.uuid);
  if (badUuid !== undefined) return badUuid;
  const badKey = checkPublicKey(`${path}.identityPublicKey`, m.identityPublicKey);
  if (badKey !== undefined) return badKey;
  if (withRandom) {
    try {
      decodeBase64urlStrict(m.random as string, 16, 'candidacy random');
    } catch {
      return refuse('wrong-type', `${path}.random`, `${path}.random must be the candidacy random: 16 bytes as unpadded base64url text (22 characters)`);
    }
  }
  // The name rule is the registration's: everything else of the synthetic body is valid here, so only the name can be refused.
  try {
    assertRegistrationBody({ v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identityPublicKey, serial: 1, validFrom: 1, validTo: 2, adminKeyId: '0'.repeat(32) });
  } catch (e) {
    return refuse('bad-body', `${path}.name`, `${path}.name: ${(e as Error).message}`);
  }
  return undefined;
}

function parseApproveCandidacy(raw: Record<string, unknown>): ParsedMessage {
  const badKey = checkKeyId('adminKeyId', raw.adminKeyId);
  if (badKey !== undefined) return badKey;
  const badLabel = checkLabel(raw);
  if (badLabel !== undefined) return badLabel;
  const badCandidate = checkMachine('candidate', raw.candidate, true);
  if (badCandidate !== undefined) return badCandidate;
  if (raw.adminMachine !== null) {
    const badAdmin = checkMachine('adminMachine', raw.adminMachine, false);
    if (badAdmin !== undefined) return badAdmin;
  }
  const c = raw.candidate as Record<string, string>;
  const a = raw.adminMachine as Record<string, string> | null;
  const message: ApproveCandidacyPageMessage = {
    v: 1,
    type: 'approve-candidacy',
    adminKeyId: raw.adminKeyId as string,
    candidate: { uuid: c.uuid as string, name: c.name as string, identityPublicKey: c.identityPublicKey as string, random: c.random as string },
    adminMachine: a === null ? null : { uuid: a.uuid as string, name: a.name as string, identityPublicKey: a.identityPublicKey as string },
  };
  if ('label' in raw) message.label = raw.label as string;
  return { ok: true, message };
}

/** `{ body, signature }` with the body checked by its own validator (the signature itself is verified by the extension against the pinned key). */
function checkSigned(path: string, value: unknown, assertBody: (body: unknown) => void, what: string): MessageRefusal | undefined {
  const shape = checkShape(path, value, ['body', 'signature']);
  if (shape !== undefined) return shape;
  const s = value as { body: unknown; signature: unknown };
  try {
    if (typeof s.signature !== 'string') throw new Error('not text');
    decodeBase64urlStrict(s.signature, 64, 'signature');
  } catch {
    return refuse('wrong-type', `${path}.signature`, `${path}.signature must be the 64-byte signature as unpadded base64url text (86 characters)`);
  }
  try {
    assertBody(s.body);
  } catch (e) {
    return refuse('bad-body', `${path}.body`, `${path}.body: ${what} refused: ${(e as Error).message}`);
  }
  return undefined;
}

function parseDistribute(raw: Record<string, unknown>): ParsedMessage {
  const badKey = checkKeyId('adminKeyId', raw.adminKeyId);
  if (badKey !== undefined) return badKey;
  const badLabel = checkLabel(raw);
  if (badLabel !== undefined) return badLabel;
  const badAdmin = checkUuid('adminUuid', raw.adminUuid);
  if (badAdmin !== undefined) return badAdmin;
  if (typeof raw.selfRegistration !== 'boolean') return refuse('wrong-type', 'selfRegistration', 'selfRegistration must be true or false');
  if (!Array.isArray(raw.others)) return refuse('wrong-type', 'others', 'others must be a list of the signed registrations of the other trusted machines');
  if (raw.others.length > MAX_DISTRIBUTE_PEERS) {
    return refuse('too-large', 'others', `${raw.others.length} other machines is more than the ${MAX_DISTRIBUTE_PEERS} the extension window can show: run \`machine admin distribute <machine>\` in a terminal`);
  }
  // Plain JSON, bounded in depth and size, before anything is looked at: the same walk as the body of a `sign` message.
  for (const field of ['subject', 'others', 'noticeRecipients', 'aliases']) {
    const problem = walkBody(raw[field], field, 0, { bytes: 0 });
    if (problem !== undefined) return problem;
  }
  const size = new TextEncoder().encode(canonicalize({ subject: raw.subject, others: raw.others, noticeRecipients: raw.noticeRecipients, aliases: raw.aliases } as Json)).length;
  if (size > MAX_DISTRIBUTE_BYTES) return refuse('too-large', 'message', `the registrations and lists are ${size} bytes once canonical, above the limit of ${MAX_DISTRIBUTE_BYTES}: run \`machine admin distribute <machine>\` in a terminal`);
  const badSubject = checkSigned('subject', raw.subject, assertRegistrationBody, 'the registration');
  if (badSubject !== undefined) return badSubject;
  for (let i = 0; i < raw.others.length; i++) {
    const bad = checkSigned(`others[${i}]`, raw.others[i], assertRegistrationBody, 'the registration');
    if (bad !== undefined) return bad;
  }
  if (raw.noticeRecipients !== null) {
    const bad = checkSigned('noticeRecipients', raw.noticeRecipients, assertNoticeRecipientsBody, 'the list of notice recipients');
    if (bad !== undefined) return bad;
  }
  if (raw.aliases !== null) {
    const bad = checkSigned('aliases', raw.aliases, assertAliasesBody, 'the list of aliases');
    if (bad !== undefined) return bad;
  }
  const message: DistributePageMessage = {
    v: 1,
    type: 'distribute',
    adminKeyId: raw.adminKeyId as string,
    adminUuid: raw.adminUuid as string,
    subject: raw.subject as SignedRegistration,
    others: raw.others as SignedRegistration[],
    noticeRecipients: raw.noticeRecipients as SignedNoticeRecipients | null,
    aliases: raw.aliases as SignedAliases | null,
    selfRegistration: raw.selfRegistration,
  };
  if ('label' in raw) message.label = raw.label as string;
  return { ok: true, message };
}

function parseSign(raw: Record<string, unknown>): ParsedMessage {
  const domain = raw.domain;
  if (typeof domain !== 'string') return refuse('wrong-type', 'domain', `domain must be text: one of ${SIGNER_DOMAINS.join(', ')}`);
  if (!isSignerDomain(domain)) {
    return refuse('unknown-domain', 'domain', `domain ${excerpt(domain)} is not signed by this extension: the 7 domains are ${SIGNER_DOMAINS.join(', ')} (there is no raw-sign)`);
  }
  const badKey = checkKeyId('adminKeyId', raw.adminKeyId);
  if (badKey !== undefined) return badKey;
  const badLabel = checkLabel(raw);
  if (badLabel !== undefined) return badLabel;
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
      if (m.keyFile !== undefined) {
        if (typeof m.keyFile !== 'string') return refuse('wrong-type', 'keyFile', 'keyFile must be text: the content of the encrypted admin key file, or omit it');
        if (m.keyFile.length > MAX_KEY_FILE_CHARS) return refuse('too-large', 'keyFile', 'keyFile is above 64 KiB: only the encrypted admin key file written by `machine admin init` is sent');
        return { ok: true, message: { v: 1, type: 'pair', adminKeyId: m.adminKeyId as string, adminPublicKey: m.adminPublicKey as string, keyFile: m.keyFile } };
      }
      return { ok: true, message: { v: 1, type: 'pair', adminKeyId: m.adminKeyId as string, adminPublicKey: m.adminPublicKey as string } };
    }
    case 'sign':
      return parseSign(m);
    case 'approve-candidacy':
      return parseApproveCandidacy(m);
    case 'distribute':
      return parseDistribute(m);
  }
}
