import type { SignedDocument, SignedRegistration } from '@wadeck-app/machine-core';
import { assertAliasesBody, type SignedAliases } from '../aliases.js';
import { decodeBase64urlStrict } from '../base64url.js';
import { canonicalize, type Json } from '../canonical.js';
import { MAX_DOCUMENT_BYTES, POLICY_DOMAIN, assertRegistrationBody } from '../documents.js';
import { NOTICE_RECIPIENTS_DOMAIN, assertNoticeRecipientsBody, type SignedNoticeRecipients } from '../noticeRecipients.js';
import { BodyProblem, assertBodyForDomain } from './bodies.js';
import { SIGNER_DOMAINS, isSignerDomain, type SignerDomain } from './domains.js';
import { KEEP_PRESETS, type KeepChoice } from './keepTiming.js';
import { isRecord } from '@wadeck-app/machine-core/src/isRecord.js';

// The strict, versioned messages a page sends to the signer extension (spec browser-signer-extension.md section 5, with the corrections of section 16).
// Pure: the router of the extension calls `parsePageMessage` on whatever arrives and answers `refusalReply` when it says no. Nothing here trusts the
// sender: the origin check and the click belong to the extension.

export const SIGNER_PROTOCOL_VERSION = 1;
/** `sign-many` is the only message of protocol 2 (one click for every document of one user action); every other type stays on protocol 1. */
export const SIGNER_PROTOCOL_VERSION_MANY = 2;
/** At most this many items (signatures and seals) in one `sign-many` message: every one is in the window, none hidden. */
export const MAX_MANY_ITEMS = 60;
/** The canonical size of all the items of one `sign-many` message (each body is still capped by MAX_BODY_BYTES). */
export const MAX_MANY_BYTES = 16 * MAX_DOCUMENT_BYTES;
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
export const MESSAGE_TYPES = ['status', 'pair', 'sign', 'lock', 'setKeepUnlocked', 'approve-candidacy', 'distribute', 'sign-many'] as const;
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
/** A document the page proposes to sign: exactly what a `sign` message carries. */
export interface ManySignItem {
  kind: 'sign';
  domain: SignerDomain;
  body: Record<string, Json>;
  /**
   * policy/v1 only: the signed policy this one is edited from, for the review of what changes. NOT trusted: the extension compares with it only after it verified
   * the signature with its pinned key. Sent only to a build whose status says `previousPolicy` (an older one refuses an unknown field).
   */
  previous?: { body: Record<string, Json>; signature: string };
}
/**
 * A sealed inbox document the EXTENSION builds after it signed what it seals (its content depends on the signature, so a page cannot propose its body): the policy or the
 * notice list of an earlier `sign` item (`of`), or a notice list already signed and stored (`signed`, verified with the pinned key). Nothing else can be sealed.
 */
export interface ManySealItem {
  kind: 'seal';
  docKind: 'policy' | 'notice-recipients';
  /** The addressee machine. For a policy it must be the target of the policy. */
  to: string;
  /** The identity public key of the addressee, 32 bytes, unpadded base64url. */
  recipientIdentityPublicKey: string;
  /** Index of an EARLIER `sign` item of the matching domain. */
  of?: number;
  /** An already signed notice list (only for `notice-recipients`). */
  signed?: { body: Record<string, Json>; signature: string };
}
export type ManyItem = ManySignItem | ManySealItem;
export interface SignManyPageMessage {
  v: 2;
  type: 'sign-many';
  adminKeyId: string;
  items: ManyItem[];
  /** Text of the page, shown apart as "from the page, untrusted". Never part of the summary. */
  label?: string;
}
export type PageMessage = StatusPageMessage | LockPageMessage | SetKeepUnlockedPageMessage | PairPageMessage | SignPageMessage | ApproveCandidacyPageMessage | DistributePageMessage | SignManyPageMessage;

/** Every code of a refused message; the page proves each has words (`REFUSAL_WORDS` of the page). `clock-ahead`/`clock-behind`: a body dated outside the clock bound of the extension. */
export const REFUSAL_CODES = [
  'bad-message',
  'bad-version',
  'unknown-type',
  'unknown-field',
  'missing-field',
  'wrong-type',
  'too-large',
  'unknown-domain',
  'bad-body',
  'key-mismatch',
  'bad-signature',
  'clock-ahead',
  'clock-behind',
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** Every code of a refused sign request: the refusals of a message and the answers of the extension itself. */
export const SIGN_REFUSAL_CODES = [...REFUSAL_CODES, 'declined', 'busy', 'origin-not-allowed', 'not-paired', 'wrong-key', 'internal'] as const;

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
  /** Locked or unlocked only: the expiry is not given to the page (review M4). */
  unlocked: boolean;
  keep: KeepChoice;
  keyId: string | null;
  /** The version of the extension build (CalVer, see extensionVersion.ts). Optional: a build older than the version check does not send it. */
  extVersion?: string;
  /** The message protocol versions this build speaks (`[1, 2]`: 2 is sign-many). Optional: a build older than sign-many does not send it, and the page reads that as "no sign-many". */
  protocols?: number[];
  /** The signing domains this build knows (`SIGNER_DOMAINS` of the build). Optional: an older build does not send it; the page then treats the list as not known, never as complete. */
  domains?: string[];
  /** `true` when this build checks the dates of what it signs against its own clock (`clock-ahead` / `clock-behind`). Optional: an older build does not send it, and the page reads that as NOT bounded, never as bounded. */
  clockBound?: boolean;
  /** `true` when a policy item of `sign-many` may carry `previous` (the signed policy it is edited from). */
  previousPolicy?: boolean;
}

export type ManyResult = { kind: 'signed'; signed: { body: Record<string, Json>; signature: string } } | { kind: 'sealed'; document: SignedDocument };
export type SignManyReply = { v: 2; ok: true; results: ManyResult[] } | { ok: false; code: SignRefusalCode; message: string };

export type SignRefusalCode = (typeof SIGN_REFUSAL_CODES)[number];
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
  'sign-many': ['v', 'type', 'adminKeyId', 'items', 'label'],
};
const OPTIONAL: Record<MessageType, readonly string[]> = { status: [], lock: [], setKeepUnlocked: [], pair: ['keyFile'], sign: ['label'], 'approve-candidacy': ['label'], distribute: ['label'], 'sign-many': ['label'] };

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
  if (typeof value !== 'string' || !KEY_ID.test(value)) {
    return refuse('wrong-type', field, `${field} must be the key id: 32 lowercase hex characters (machine status prints it)`);
  }
  return undefined;
}

type Walk = { bytes: number };

/** Plain JSON only, bounded in depth and size, with the path of the first problem. */
function walkBody(value: unknown, path: string, depth: number, state: Walk): MessageRefusal | undefined {
  if (depth > MAX_DEPTH) {
    return refuse('too-large', path, `${path} is nested deeper than ${MAX_DEPTH} levels: no signed document is that deep, send plain JSON`);
  }
  state.bytes += 1;
  if (state.bytes > 2 * MAX_BODY_BYTES) {
    return refuse('too-large', 'body', `the body is above ${MAX_BODY_BYTES} bytes (64 KiB): remove entries, or split the change into several documents`);
  }
  switch (typeof value) {
    case 'boolean':
      return undefined;
    case 'string':
      state.bytes += value.length;
      return undefined;
    case 'number':
      if (!Number.isSafeInteger(value)) {
        return refuse('wrong-type', path, `${path} must be a whole number (a safe integer); fractions, NaN and Infinity are never signed: round it before sending`);
      }
      return undefined;
    case 'undefined':
      return refuse('wrong-type', path, `${path} is undefined: remove the key or give it a value`);
    case 'object':
      break;
    case 'function':
    case 'symbol':
    case 'bigint':
      return refuse('wrong-type', path, `${path} is a ${typeof value}, which cannot be signed: send plain JSON`);
  }
  if (value === null) {
    return undefined;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const problem = walkBody(value[i], `${path}[${i}]`, depth + 1, state);
      if (problem !== undefined) {
        return problem;
      }
    }
    return undefined;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return refuse('wrong-type', path, `${path} is not a plain JSON object: convert it to plain data before sending`);
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === '__proto__') {
      return refuse('wrong-type', `${path}.__proto__`, `${path} has a "__proto__" key, which is refused: remove it`);
    }
    state.bytes += key.length;
    const problem = walkBody(child, `${path}.${key}`, depth + 1, state);
    if (problem !== undefined) {
      return problem;
    }
  }
  return undefined;
}

function checkLabel(raw: Record<string, unknown>): MessageRefusal | undefined {
  if (!('label' in raw)) {
    return undefined;
  }
  const label = raw.label;
  if (typeof label !== 'string') {
    return refuse('wrong-type', 'label', 'label must be text (1 to 80 printable ASCII characters), or omitted');
  }
  if (label.length === 0) {
    return refuse('wrong-type', 'label', `label is empty: write 1 to ${MAX_LABEL_LENGTH} printable ASCII characters, or omit it`);
  }
  if (label.length > MAX_LABEL_LENGTH) {
    return refuse('too-large', 'label', `label is ${label.length} characters, the limit is ${MAX_LABEL_LENGTH}: shorten it`);
  }
  if (!PRINTABLE_ASCII.test(label)) {
    return refuse('wrong-type', 'label', 'label must use printable ASCII only (no control or non-ASCII characters): rewrite it');
  }
  return undefined;
}

// ---- E4: approve-candidacy and distribute

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkUuid(path: string, value: unknown): MessageRefusal | undefined {
  if (typeof value !== 'string' || !UUID_V4.test(value)) {
    return refuse('wrong-type', path, `${path} must be a lowercase version 4 UUID (machine status prints it)`);
  }
  return undefined;
}

/** An object with exactly these fields (a name the page invents is refused, never ignored). */
function checkShape(path: string, value: unknown, fields: readonly string[]): MessageRefusal | undefined {
  if (!isPlainObject(value)) {
    return refuse('wrong-type', path, `${path} must be an object with ${fields.join(', ')}`);
  }
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) {
      return refuse('unknown-field', `${path}.${key}`, `unknown field ${path}.${key} (${excerpt(key)}): remove it (${path} holds ${fields.join(', ')})`);
    }
  }
  for (const key of fields) {
    if (!(key in value)) {
      return refuse('missing-field', `${path}.${key}`, `${path}.${key} is missing: add it`);
    }
  }
  return undefined;
}

function checkPublicKey(path: string, value: unknown): MessageRefusal | undefined {
  try {
    if (typeof value !== 'string') {
      throw new Error('not text');
    }
    decodeBase64urlStrict(value, 32, 'public key');
    return undefined;
  } catch {
    return refuse('wrong-type', path, `${path} must be the 32-byte public key as unpadded base64url text (43 characters)`);
  }
}

function checkMachine(path: string, value: unknown, withRandom: boolean): MessageRefusal | undefined {
  const shape = checkShape(path, value, withRandom ? ['uuid', 'name', 'identityPublicKey', 'random'] : ['uuid', 'name', 'identityPublicKey']);
  if (shape !== undefined) {
    return shape;
  }
  if (!isRecord(value)) {
    return shape ?? refuse('wrong-type', path, `${path} must be an object`);
  }
  const m = value;
  const badUuid = checkUuid(`${path}.uuid`, m.uuid);
  if (badUuid !== undefined) {
    return badUuid;
  }
  const badKey = checkPublicKey(`${path}.identityPublicKey`, m.identityPublicKey);
  if (badKey !== undefined) {
    return badKey;
  }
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
  if (badKey !== undefined) {
    return badKey;
  }
  const badLabel = checkLabel(raw);
  if (badLabel !== undefined) {
    return badLabel;
  }
  const badCandidate = checkMachine('candidate', raw.candidate, true);
  if (badCandidate !== undefined) {
    return badCandidate;
  }
  if (raw.adminMachine !== null) {
    const badAdmin = checkMachine('adminMachine', raw.adminMachine, false);
    if (badAdmin !== undefined) {
      return badAdmin;
    }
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
  if ('label' in raw) {
    message.label = raw.label as string;
  }
  return { ok: true, message };
}

/** `{ body, signature }` with the body checked by its own validator (the signature itself is verified by the extension against the pinned key). */
function checkSigned(path: string, value: unknown, assertBody: (body: unknown) => void, what: string): MessageRefusal | undefined {
  const shape = checkShape(path, value, ['body', 'signature']);
  if (shape !== undefined) {
    return shape;
  }
  const s = value as { body: unknown; signature: unknown };
  try {
    if (typeof s.signature !== 'string') {
      throw new Error('not text');
    }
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
  if (badKey !== undefined) {
    return badKey;
  }
  const badLabel = checkLabel(raw);
  if (badLabel !== undefined) {
    return badLabel;
  }
  const badAdmin = checkUuid('adminUuid', raw.adminUuid);
  if (badAdmin !== undefined) {
    return badAdmin;
  }
  if (typeof raw.selfRegistration !== 'boolean') {
    return refuse('wrong-type', 'selfRegistration', 'selfRegistration must be true or false');
  }
  if (!Array.isArray(raw.others)) {
    return refuse('wrong-type', 'others', 'others must be a list of the signed registrations of the other trusted machines');
  }
  if (raw.others.length > MAX_DISTRIBUTE_PEERS) {
    return refuse('too-large', 'others', `${raw.others.length} other machines is more than the ${MAX_DISTRIBUTE_PEERS} the extension window can show: run \`machine admin resend <machine>\` in a terminal`);
  }
  // Plain JSON, bounded in depth and size, before anything is looked at: the same walk as the body of a `sign` message.
  for (const field of ['subject', 'others', 'noticeRecipients', 'aliases']) {
    const problem = walkBody(raw[field], field, 0, { bytes: 0 });
    if (problem !== undefined) {
      return problem;
    }
  }
  const size = new TextEncoder().encode(canonicalize({ subject: raw.subject, others: raw.others, noticeRecipients: raw.noticeRecipients, aliases: raw.aliases } as Json)).length;
  if (size > MAX_DISTRIBUTE_BYTES) {
    return refuse('too-large', 'message', `the registrations and lists are ${size} bytes once canonical, above the limit of ${MAX_DISTRIBUTE_BYTES}: run \`machine admin resend <machine>\` in a terminal`);
  }
  const badSubject = checkSigned('subject', raw.subject, assertRegistrationBody, 'the registration');
  if (badSubject !== undefined) {
    return badSubject;
  }
  for (let i = 0; i < raw.others.length; i++) {
    const bad = checkSigned(`others[${i}]`, raw.others[i], assertRegistrationBody, 'the registration');
    if (bad !== undefined) {
      return bad;
    }
  }
  if (raw.noticeRecipients !== null) {
    const bad = checkSigned('noticeRecipients', raw.noticeRecipients, assertNoticeRecipientsBody, 'the list of notice recipients');
    if (bad !== undefined) {
      return bad;
    }
  }
  if (raw.aliases !== null) {
    const bad = checkSigned('aliases', raw.aliases, assertAliasesBody, 'the list of aliases');
    if (bad !== undefined) {
      return bad;
    }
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
  if ('label' in raw) {
    message.label = raw.label as string;
  }
  return { ok: true, message };
}

function parseSign(raw: Record<string, unknown>): ParsedMessage {
  const domain = raw.domain;
  if (typeof domain !== 'string') {
    return refuse('wrong-type', 'domain', `domain must be text: one of ${SIGNER_DOMAINS.join(', ')}`);
  }
  if (!isSignerDomain(domain)) {
    return refuse('unknown-domain', 'domain', `domain ${excerpt(domain)} is not signed by this extension: the 7 domains are ${SIGNER_DOMAINS.join(', ')} (there is no raw-sign)`);
  }
  const badKey = checkKeyId('adminKeyId', raw.adminKeyId);
  if (badKey !== undefined) {
    return badKey;
  }
  const badLabel = checkLabel(raw);
  if (badLabel !== undefined) {
    return badLabel;
  }
  const body = raw.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return refuse('wrong-type', 'body', 'body must be a plain JSON object (the unsigned document of the domain)');
  }
  const problem = walkBody(body, 'body', 0, { bytes: 0 });
  if (problem !== undefined) {
    return problem;
  }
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
  if ('label' in raw) {
    message.label = raw.label as string;
  }
  return { ok: true, message };
}

const prefixed = (index: number, r: MessageRefusal): MessageRefusal => refuse(r.code, `items[${index}].${r.field}`, `items[${index}]: ${r.message}`);

function parseManyItem(raw: unknown, index: number, adminKeyId: string, items: ManyItem[]): { ok: true; item: ManyItem } | MessageRefusal {
  const path = `items[${index}]`;
  if (!isPlainObject(raw)) {
    return refuse('wrong-type', path, `${path} must be an object: { kind: 'sign', domain, body } or { kind: 'seal', docKind, to, recipientIdentityPublicKey, of }`);
  }
  if (raw.kind === 'sign') {
    const shape = checkShape(path, raw, ['kind', 'domain', 'body', ...('previous' in raw ? ['previous'] : [])]);
    if (shape !== undefined) {
      return shape;
    }
    const parsed = parseSign({ v: 1, type: 'sign', domain: raw.domain, body: raw.body, adminKeyId });
    if (!parsed.ok) {
      return prefixed(index, parsed);
    }
    const m = parsed.message as SignPageMessage;
    if (!('previous' in raw)) {
      return { ok: true, item: { kind: 'sign', domain: m.domain, body: m.body } };
    }
    if (m.domain !== POLICY_DOMAIN) {
      return refuse('unknown-field', `${path}.previous`, `${path}.previous is only for a policy: remove it`);
    }
    // Shape and size only: whether it can be compared with is decided by the extension (signature, machine, version), which says why when not.
    const badShape = checkShape(`${path}.previous`, raw.previous, ['body', 'signature']) ?? walkBody(raw.previous, `${path}.previous`, 0, { bytes: 0 });
    if (badShape !== undefined) {
      return badShape;
    }
    return { ok: true, item: { kind: 'sign', domain: m.domain, body: m.body, previous: raw.previous as NonNullable<ManySignItem['previous']> } };
  }
  if (raw.kind !== 'seal') {
    return refuse('wrong-type', `${path}.kind`, `${path}.kind must be "sign" or "seal" (there is no raw signature)`);
  }
  const byIndex = 'of' in raw;
  if (!byIndex && !('signed' in raw)) {
    return refuse('missing-field', path, `${path} is a seal and needs "of" (the index of an earlier sign item) or "signed" (a stored, already signed notice list): add one`);
  }
  const shape = checkShape(path, raw, ['kind', 'docKind', 'to', 'recipientIdentityPublicKey', byIndex ? 'of' : 'signed']);
  if (shape !== undefined) {
    return shape;
  }
  if (raw.docKind !== 'policy' && raw.docKind !== 'notice-recipients') {
    return refuse('wrong-type', `${path}.docKind`, `${path}.docKind must be "policy" or "notice-recipients": the extension seals nothing else`);
  }
  const docKind = raw.docKind;
  const badTo = checkUuid(`${path}.to`, raw.to);
  if (badTo !== undefined) {
    return badTo;
  }
  const badKey = checkPublicKey(`${path}.recipientIdentityPublicKey`, raw.recipientIdentityPublicKey);
  if (badKey !== undefined) {
    return badKey;
  }
  const item: ManySealItem = { kind: 'seal', docKind, to: raw.to as string, recipientIdentityPublicKey: raw.recipientIdentityPublicKey as string };
  if (byIndex) {
    const of = raw.of;
    const earlier = typeof of === 'number' && Number.isInteger(of) && of >= 0 && of < index ? items[of] : undefined;
    const wantedDomain = docKind === 'policy' ? POLICY_DOMAIN : NOTICE_RECIPIENTS_DOMAIN;
    if (earlier === undefined || earlier.kind !== 'sign' || earlier.domain !== wantedDomain) {
      return refuse('bad-body', `${path}.of`, `${path}.of must be the index of an EARLIER sign item of the domain ${wantedDomain} (a ${docKind} is sealed from the signature of that item): reorder the items`);
    }
    if (docKind === 'policy' && (earlier.body as { target?: unknown }).target !== item.to) {
      return refuse('bad-body', `${path}.to`, `${path}.to is not the target of the policy it seals: a policy is sealed to the machine it is for; rebuild the request`);
    }
    item.of = of as number;
  } else {
    if (docKind !== 'notice-recipients') {
      return refuse('bad-body', `${path}.docKind`, `${path}.docKind: only a notice list can be sealed from a stored signature; a policy is sealed from the item that signs it ("of")`);
    }
    const problem = walkBody(raw.signed, `${path}.signed`, 0, { bytes: 0 });
    if (problem !== undefined) {
      return problem;
    }
    const bad = checkSigned(`${path}.signed`, raw.signed, assertNoticeRecipientsBody, 'the list of notice recipients');
    if (bad !== undefined) {
      return bad;
    }
    item.signed = raw.signed as ManySealItem['signed'];
  }
  return { ok: true, item };
}

function parseSignMany(raw: Record<string, unknown>): ParsedMessage {
  const badKey = checkKeyId('adminKeyId', raw.adminKeyId);
  if (badKey !== undefined) {
    return badKey;
  }
  const badLabel = checkLabel(raw);
  if (badLabel !== undefined) {
    return badLabel;
  }
  if (!Array.isArray(raw.items)) {
    return refuse('wrong-type', 'items', 'items must be a list of the documents to sign (and the seals to build) for ONE user action');
  }
  if (raw.items.length === 0) {
    return refuse('missing-field', 'items', 'items is empty: nothing to sign');
  }
  if (raw.items.length > MAX_MANY_ITEMS) {
    return refuse('too-large', 'items', `${raw.items.length} items is more than the ${MAX_MANY_ITEMS} the extension window can account for: split the action, or use the command line`);
  }
  const items: ManyItem[] = [];
  for (let i = 0; i < raw.items.length; i++) {
    const r = parseManyItem(raw.items[i], i, raw.adminKeyId as string, items);
    if (!r.ok) {
      return r;
    }
    items.push(r.item);
  }
  const size = new TextEncoder().encode(canonicalize(items as unknown as Json)).length;
  if (size > MAX_MANY_BYTES) {
    return refuse('too-large', 'items', `the items are ${size} bytes once canonical, above the limit of ${MAX_MANY_BYTES}: split the action, or use the command line`);
  }
  const message: SignManyPageMessage = { v: 2, type: 'sign-many', adminKeyId: raw.adminKeyId as string, items };
  if ('label' in raw) {
    message.label = raw.label as string;
  }
  return { ok: true, message };
}

/** The only door of a page message into the extension. `raw` is whatever `onMessageExternal` delivered. */
export function parsePageMessage(raw: unknown): ParsedMessage {
  if (!isRecord(raw)) {
    return refuse('bad-message', 'message', 'the message must be an object { v: 1, type, ... }: send an object, not text, a list or null');
  }
  const m = raw;
  if (!('v' in m)) {
    return refuse('missing-field', 'v', `"v" is missing: send v: ${SIGNER_PROTOCOL_VERSION} (the version of this message format)`);
  }
  if (m.v !== SIGNER_PROTOCOL_VERSION && m.v !== SIGNER_PROTOCOL_VERSION_MANY) {
    return refuse('bad-version', 'v', `v must be the number ${SIGNER_PROTOCOL_VERSION} (got ${excerpt(m.v)}): update the extension or the module so that both speak version ${SIGNER_PROTOCOL_VERSION}`);
  }
  if (!('type' in m)) {
    return refuse('missing-field', 'type', `"type" is missing: one of ${MESSAGE_TYPES.join(', ')}`);
  }
  if (typeof m.type !== 'string') {
    return refuse('wrong-type', 'type', `type must be text: one of ${MESSAGE_TYPES.join(', ')}`);
  }
  if (!(MESSAGE_TYPES as readonly string[]).includes(m.type)) {
    return refuse('unknown-type', 'type', `type ${excerpt(m.type)} is not known: the types are ${MESSAGE_TYPES.join(', ')} (there is no raw-sign: only the 7 documents of the signing domains)`);
  }
  const type = m.type as MessageType;
  const wanted = type === 'sign-many' ? SIGNER_PROTOCOL_VERSION_MANY : SIGNER_PROTOCOL_VERSION;
  if (m.v !== wanted) {
    return refuse('bad-version', 'v', `a "${type}" message must have v: ${wanted} (got ${excerpt(m.v)}): ${type === 'sign-many' ? 'sign-many is protocol 2' : 'every other message is protocol 1'}; update the extension or the module so that both speak the same version`);
  }
  const fieldProblem = checkFields(m, type);
  if (fieldProblem !== undefined) {
    return fieldProblem;
  }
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
      if (badId !== undefined) {
        return badId;
      }
      try {
        if (typeof m.adminPublicKey !== 'string') {
          throw new Error('not text');
        }
        decodeBase64urlStrict(m.adminPublicKey, 32, 'public key');
      } catch {
        return refuse('wrong-type', 'adminPublicKey', 'adminPublicKey must be the 32-byte public key as unpadded base64url text (43 characters)');
      }
      if (m.keyFile !== undefined) {
        if (typeof m.keyFile !== 'string') {
          return refuse('wrong-type', 'keyFile', 'keyFile must be text: the content of the encrypted admin key file, or omit it');
        }
        if (m.keyFile.length > MAX_KEY_FILE_CHARS) {
          return refuse('too-large', 'keyFile', 'keyFile is above 64 KiB: only the encrypted admin key file written by `machine admin init` is sent');
        }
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
    case 'sign-many':
      return parseSignMany(m);
  }
}
