import { CARRY_PUT_FRAME_BYTES } from './carry.js';
import { parseCarryAck, type CarryAck } from './carryAck.js';
import { ID_PATTERN, type SignedDocument } from './document.js';

// Wire frames of the carrier hand-over (carriers.md 3.3, decision 191, T-163). Every frame is read ONLY inside an authenticated session after the hello and the
// revocation merge (the listener enforces that). Strict fixed fields, unknown field refused, bounded, every refusal names the cause. No I/O.

import { CARRY_HAVE_MAX_ACKS, CARRY_HAVE_MAX_HELD } from './carry.js';

// Ids a `carry-have` may list, and acks it may carry (decision 174 Q7): defined with the store, which builds the inventory.
export { CARRY_HAVE_MAX_ACKS, CARRY_HAVE_MAX_HELD };
export const CARRY_STORED_STATUSES = ['stored', 'duplicate', 'refused'] as const;
export type CarryStoredStatus = (typeof CARRY_STORED_STATUSES)[number];

type Fail = { ok: false; message: string };

function open(name: string, message: unknown, fields: string[]): { m: Record<string, unknown> } | Fail {
  const fail = (text: string): Fail => ({ ok: false, message: `${name}: ${text}` });
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return fail('the frame must be an object');
  }
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(message));
  } catch {
    return fail('the frame cannot be serialized');
  }
  if (size > CARRY_PUT_FRAME_BYTES) {
    return fail(`the frame is larger than ${CARRY_PUT_FRAME_BYTES} bytes`);
  }
  const m: Record<string, unknown> = Object.fromEntries(Object.entries(message));
  for (const key of Object.keys(m)) if (key !== 'type' && !fields.includes(key)) {
    return fail(`unknown field "${key}"`);
  }
  if (m['type'] !== name) {
    return fail(`type must be "${name}"`);
  }
  return { m };
}

const isFail = (x: { m: Record<string, unknown> } | Fail): x is Fail => 'ok' in x;
const isId = (x: unknown): x is string => typeof x === 'string' && ID_PATTERN.test(x);

function idList(name: string, field: string, value: unknown, max: number, allowEmpty: boolean): { ids: string[] } | Fail {
  const fail = (text: string): Fail => ({ ok: false, message: `${name}: ${text}` });
  if (!Array.isArray(value)) {
    return fail(`${field} must be a list of document ids`);
  }
  if (value.length > max) {
    return fail(`${field} lists ${value.length} entries, the limit is ${max}: send the most recent ${max} only`);
  }
  if (!allowEmpty && value.length === 0) {
    return fail(`${field} must not be empty`);
  }
  const seen = new Set<string>();
  for (const [i, id] of value.entries()) {
    if (!isId(id)) {
      return fail(`${field}[${i}] must be a document id (22 characters of unpadded base64url)`);
    }
    if (seen.has(id)) {
      return fail(`${field} lists the id ${id} twice`);
    }
    seen.add(id);
  }
  return { ids: value as string[] };
}

function ackList(name: string, field: string, value: unknown, allowEmpty: boolean): { acks: CarryAck[] } | Fail {
  const fail = (text: string): Fail => ({ ok: false, message: `${name}: ${text}` });
  if (!Array.isArray(value)) {
    return fail(`${field} must be a list of signed acks`);
  }
  if (value.length > CARRY_HAVE_MAX_ACKS) {
    return fail(`${field} carries ${value.length} acks, the limit is ${CARRY_HAVE_MAX_ACKS}: send the most recent ${CARRY_HAVE_MAX_ACKS} only`);
  }
  if (!allowEmpty && value.length === 0) {
    return fail(`${field} must not be empty`);
  }
  const acks: CarryAck[] = [];
  for (const [i, raw] of value.entries()) {
    const parsed = parseCarryAck(raw);
    if (!parsed.ok) {
      return fail(`${field}[${i}]: ${parsed.message}`);
    }
    acks.push(parsed.ack);
  }
  return { acks };
}

// carry-have { held, acks }
export interface CarryHaveFrame {
  type: 'carry-have';
  held: string[];
  acks: CarryAck[];
}
export const buildCarryHave = (have: { held: string[]; acks: CarryAck[] }): CarryHaveFrame => ({ type: 'carry-have', held: have.held, acks: have.acks });

export function parseCarryHave(message: unknown): { ok: true; held: string[]; acks: CarryAck[] } | Fail {
  const o = open('carry-have', message, ['held', 'acks']);
  if (isFail(o)) {
    return o;
  }
  const held = idList('carry-have', 'held', o.m['held'], CARRY_HAVE_MAX_HELD, true);
  if ('ok' in held) {
    return held;
  }
  const acks = ackList('carry-have', 'acks', o.m['acks'], true);
  if ('ok' in acks) {
    return acks;
  }
  return { ok: true, held: held.ids, acks: acks.acks };
}

// carry-want { id }
export interface CarryWantFrame {
  type: 'carry-want';
  id: string;
}
export const buildCarryWant = (id: string): CarryWantFrame => ({ type: 'carry-want', id });

export function parseCarryWant(message: unknown): { ok: true; id: string } | Fail {
  const o = open('carry-want', message, ['id']);
  if (isFail(o)) {
    return o;
  }
  if (!isId(o.m['id'])) {
    return { ok: false, message: 'carry-want: id must be a document id (22 characters of unpadded base64url)' };
  }
  return { ok: true, id: o.m['id'] };
}

// carry-doc { document }
export interface CarryDocFrame {
  type: 'carry-doc';
  document: SignedDocument;
}
export const buildCarryDoc = (document: SignedDocument): CarryDocFrame => ({ type: 'carry-doc', document });

export function parseCarryDoc(message: unknown): { ok: true; document: unknown } | Fail {
  const o = open('carry-doc', message, ['document']);
  if (isFail(o)) {
    return o;
  }
  const document = o.m['document'];
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    return { ok: false, message: 'carry-doc: document must be a signed document ({ body, signature })' };
  }
  return { ok: true, document };
}

// carry-stored { id, status, reason?, message? }: the answer to carry-put (D-C9)
export type CarryStoredInput = { id: string; status: 'stored' | 'duplicate' } | { id: string; status: 'refused'; reason: string; message: string };
export type CarryStoredFrame = { type: 'carry-stored' } & CarryStoredInput;

const MAX_REASON = 64;
const MAX_MESSAGE = 512;

export function buildCarryStored(input: CarryStoredInput): CarryStoredFrame {
  if (input.status === 'refused' && (typeof input.reason !== 'string' || typeof input.message !== 'string')) {
    throw new Error('carry-stored: a refused answer needs a reason and a message (the sender must be able to name the cause)');
  }
  // The message is bounded so a long refusal text never makes the answer itself unparsable.
  return input.status === 'refused'
    ? { type: 'carry-stored', id: input.id, status: 'refused', reason: input.reason.slice(0, MAX_REASON), message: input.message.slice(0, MAX_MESSAGE) }
    : { type: 'carry-stored', id: input.id, status: input.status };
}

export function parseCarryStored(message: unknown): ({ ok: true } & CarryStoredInput) | Fail {
  const o = open('carry-stored', message, ['id', 'status', 'reason', 'message']);
  if (isFail(o)) {
    return o;
  }
  const fail = (text: string): Fail => ({ ok: false, message: `carry-stored: ${text}` });
  const { id, status, reason, message: text } = o.m;
  if (!isId(id)) {
    return fail('id must be a document id (22 characters of unpadded base64url)');
  }
  if (status === 'stored' || status === 'duplicate') {
    if (reason !== undefined || text !== undefined) {
      return fail(`a "${status}" answer carries no reason or message`);
    }
    return { ok: true, id, status };
  }
  if (status === 'refused') {
    if (typeof reason !== 'string' || reason.length === 0 || reason.length > MAX_REASON) {
      return fail(`a "refused" answer needs a reason of 1 to ${MAX_REASON} characters`);
    }
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_MESSAGE) {
      return fail(`a "refused" answer needs a message of 1 to ${MAX_MESSAGE} characters`);
    }
    return { ok: true, id, status, reason, message: text };
  }
  return fail(`status must be one of ${CARRY_STORED_STATUSES.join(', ')}`);
}

// carry-ack { acks }: signed acks the addressee sends in the same session as the hand-over (step 5)
export interface CarryAckFrame {
  type: 'carry-ack';
  acks: CarryAck[];
}
export const buildCarryAckFrame = (acks: CarryAck[]): CarryAckFrame => ({ type: 'carry-ack', acks });

export function parseCarryAckFrame(message: unknown): { ok: true; acks: CarryAck[] } | Fail {
  const o = open('carry-ack', message, ['acks']);
  if (isFail(o)) {
    return o;
  }
  const acks = ackList('carry-ack', 'acks', o.m['acks'], false);
  if ('ok' in acks) {
    return acks;
  }
  return { ok: true, acks: acks.acks };
}
