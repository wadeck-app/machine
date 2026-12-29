import type { Json } from './canonical.js';
import { INVALID_ADMIN_KEY_MESSAGE, tryKeyId } from './keys.js';
import { signDocument, verifyDocument } from './signed.js';
import { UUID_V4 } from './document.js';
import { isRecord } from './isRecord.js';

// The `message-rights` manifest (distributed-mode.md step 5, hard rules 3 and 4): admin-signed, it lists per RECEIVING machine the topics each ORIGIN machine may send,
// (no quorum K: machine ignores task claims). A message never grants, widens or implies a right: only a manifest signed by the pinned admin key does. No I/O, no clock.

export const MESSAGE_RIGHTS_DOMAIN = 'machine/message-rights/v1';
export const MAX_MESSAGE_RIGHTS_ENTRIES = 256;
export const MAX_MESSAGE_RIGHTS_TOPICS = 16;
/**
 * Same pattern as the topic of an app message (appMessage.ts, a test pins the equality). Defined here and not imported: appMessage.ts needs document.ts at load time,
 * and document.ts needs this file, so an import would be a load cycle.
 */
export const TOPIC_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export interface MessageRightsEntry {
  /** Machine that receives, and decides. */
  receiver: string;
  /** Machine that sends. */
  origin: string;
  /** Sorted, unique, never empty. */
  topics: string[];
}

export interface MessageRightsBody {
  v: 1;
  adminKeyId: string;
  /** Replace-newer rule: a manifest with a higher serial replaces the stored one. */
  serial: number;
  issuedAt: number;
  /** Sorted by (receiver, origin), unique pairs. */
  rights: MessageRightsEntry[];
}

export interface SignedMessageRights {
  body: MessageRightsBody;
  signature: string;
}

export type MessageRightsFailure = 'malformed' | 'invalid-admin-key' | 'wrong-admin-key' | 'bad-signature';
export type MessageRightsResult = { ok: true; body: MessageRightsBody } | { ok: false; reason: MessageRightsFailure; message: string };

const KEY_ID = /^[0-9a-f]{32}$/;
const FIELDS = ['v', 'adminKeyId', 'serial', 'issuedAt', 'rights'];

export function assertMessageRightsBody(value: unknown): asserts value is MessageRightsBody {
  if (!isRecord(value)) {
    throw new Error('message-rights: the body must be an object');
  }
  const r = value;
  // The quorum K of the old task claims is gone (machine ignores task claims; the ordered log uses the strict majority of the awake machines). The version stays 1:
  // a build older than this change refuses a body WITHOUT k with its own loud error ("k must be a whole number"), and this build refuses one WITH k, so every machine
  // must be updated (they all get it with the same publish).
  if ('k' in r) {
    throw new Error('message-rights: this build has no K (the quorum is the strict majority of the awake machines): remove "k" from the file or the manifest, then sign it again with `machine admin message-rights set --file <file>`');
  }
  for (const key of Object.keys(r)) {
    if (!FIELDS.includes(key)) {
      throw new Error(`message-rights: unknown field "${key}"`);
    }
  }
  if (r['v'] !== 1) {
    throw new Error(`message-rights: unsupported version ${String(r['v'])} (this build reads version 1): update machine on this machine (\`machine cli update\`)`);
  }
  if (typeof r['adminKeyId'] !== 'string' || !KEY_ID.test(r['adminKeyId'])) {
    throw new Error('message-rights: adminKeyId must be 32 lowercase hex characters');
  }
  if (typeof r['serial'] !== 'number' || !Number.isSafeInteger(r['serial']) || r['serial'] < 1) {
    throw new Error('message-rights: serial must be a positive integer');
  }
  if (typeof r['issuedAt'] !== 'number' || !Number.isSafeInteger(r['issuedAt']) || r['issuedAt'] < 1) {
    throw new Error('message-rights: issuedAt must be epoch seconds');
  }
  if (!Array.isArray(r['rights'])) {
    throw new Error('message-rights: rights must be a list');
  }
  if (r['rights'].length > MAX_MESSAGE_RIGHTS_ENTRIES) {
    throw new Error(`message-rights: too many entries (${r['rights'].length}): at most ${MAX_MESSAGE_RIGHTS_ENTRIES}`);
  }
  let previous: string | undefined;
  for (const e of r['rights'] as unknown[]) {
    if (!isRecord(e)) {
      throw new Error('message-rights: every entry must be an object');
    }
    const entry = e;
    for (const key of Object.keys(entry)) {
      if (!['receiver', 'origin', 'topics'].includes(key)) {
        throw new Error(`message-rights: unknown entry field "${key}"`);
      }
    }
    if (typeof entry['receiver'] !== 'string' || !UUID_V4.test(entry['receiver'])) {
      throw new Error('message-rights: every receiver must be a lowercase version 4 UUID');
    }
    if (typeof entry['origin'] !== 'string' || !UUID_V4.test(entry['origin'])) {
      throw new Error('message-rights: every origin must be a lowercase version 4 UUID');
    }
    const topics = entry['topics'];
    if (!Array.isArray(topics) || topics.length === 0) {
      throw new Error(`message-rights: entry ${entry['origin']} -> ${entry['receiver']} needs at least one topic (remove the entry instead of leaving it empty)`);
    }
    if (topics.length > MAX_MESSAGE_RIGHTS_TOPICS) {
      throw new Error(`message-rights: too many topics for one entry (${topics.length}): at most ${MAX_MESSAGE_RIGHTS_TOPICS}`);
    }
    let prevTopic: string | undefined;
    for (const t of topics as unknown[]) {
      if (typeof t !== 'string' || !TOPIC_PATTERN.test(t)) {
        throw new Error(`message-rights: topic must match ${TOPIC_PATTERN}`);
      }
      if (prevTopic !== undefined && t === prevTopic) {
        throw new Error(`message-rights: duplicate topic ${t}`);
      }
      if (prevTopic !== undefined && t < prevTopic) {
        throw new Error('message-rights: topics must be sorted');
      }
      prevTopic = t;
    }
    const pair = `${entry['receiver']}\0${entry['origin']}`;
    if (previous !== undefined && pair === previous) {
      throw new Error(`message-rights: duplicate entry ${entry['origin']} -> ${entry['receiver']}`);
    }
    if (previous !== undefined && pair < previous) {
      throw new Error('message-rights: entries must be sorted by (receiver, origin)');
    }
    previous = pair;
  }
}

/** Only { body, signature }: anything else next to them is dropped before a manifest is stored. */
export function canonicalSignedMessageRights(value: unknown): SignedMessageRights {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('message-rights: a signed manifest must be an object');
  }
  const { body, signature } = value as { body?: unknown; signature?: unknown };
  if (typeof signature !== 'string') {
    throw new Error('message-rights: missing signature');
  }
  if (typeof body !== 'object' || body === null) {
    throw new Error('message-rights: missing body');
  }
  return { body: body as MessageRightsBody, signature };
}

export function signMessageRights(body: MessageRightsBody, adminPrivateKeyPkcs8: Uint8Array): SignedMessageRights {
  assertMessageRightsBody(body);
  return { body, signature: signDocument(MESSAGE_RIGHTS_DOMAIN, body as unknown as Json, adminPrivateKeyPkcs8) };
}

export function verifyMessageRights(signed: SignedMessageRights, ctx: { adminPublicKey: string }): MessageRightsResult {
  try {
    if (typeof signed !== 'object' || signed === null || typeof signed.signature !== 'string') {
      throw new Error('message-rights: missing signature');
    }
    assertMessageRightsBody(signed.body);
  } catch (e) {
    return { ok: false, reason: 'malformed', message: (e as Error).message };
  }
  const pinned = tryKeyId(ctx.adminPublicKey);
  if (pinned === undefined) {
    return { ok: false, reason: 'invalid-admin-key', message: INVALID_ADMIN_KEY_MESSAGE };
  }
  if (signed.body.adminKeyId !== pinned) {
    return { ok: false, reason: 'wrong-admin-key', message: `message-rights manifest is certified by admin key ${signed.body.adminKeyId}, but this machine pins ${pinned}` };
  }
  if (!verifyDocument(MESSAGE_RIGHTS_DOMAIN, signed.body as unknown as Json, ctx.adminPublicKey, signed.signature)) {
    return { ok: false, reason: 'bad-signature', message: 'message-rights manifest has an invalid signature; it was altered (a right changed) or not signed by the admin key' };
  }
  return { ok: true, body: signed.body };
}

export type AcceptMessageRightsResult = { ok: true; body: MessageRightsBody } | { ok: false; reason: MessageRightsFailure | 'not-newer'; message: string };

/**
 * Install rule for a manifest received from anywhere: the signature of the pinned admin key is checked FIRST (a widening without it never gets further), then the
 * replace-newer rule: an equal or older serial never replaces the held one, so a replayed older (possibly wider) manifest cannot come back.
 */
export function acceptMessageRights(current: SignedMessageRights | undefined, incoming: SignedMessageRights, ctx: { adminPublicKey: string }): AcceptMessageRightsResult {
  const verified = verifyMessageRights(incoming, ctx);
  if (!verified.ok) {
    return verified;
  }
  if (current !== undefined && incoming.body.serial <= current.body.serial) {
    return { ok: false, reason: 'not-newer', message: `message-rights manifest serial ${incoming.body.serial} does not replace the held serial ${current.body.serial}: only a higher serial replaces it` };
  }
  return { ok: true, body: verified.body };
}

/**
 * D-LOG-13: the 7 topics of the ordered log need no manifest entry. Enrolment (the admin signature on the registration) is the right: the caller checks that the origin
 * is registered and not revoked first. What protects a command is the `allow` list of each machine, not this right.
 * D-LOG-OUTCOME-IMPLIED (2026-12-27): `log-outcome` (a machine tells the submitter the outcome of its own apply, awaited-call.md) is implied the same way: it grants no
 * execution, the receiver acts on it only for a proposalId it submitted. The single source of truth is this list: no manifest row, no signature.
 */
export const LOG_TOPICS = ['log-prepare', 'log-promise', 'log-accept', 'log-accepted', 'log-decide', 'log-fetch', 'log-entries', 'log-outcome'] as const;
/** The log topics whose messages hold a command (with its stdin): they have their own, larger size cap (appMessage.ts). */
export const LOG_COMMAND_TOPICS = ['log-promise', 'log-accept', 'log-accepted', 'log-decide', 'log-entries'] as const satisfies readonly (typeof LOG_TOPICS)[number][];
/** D-LOG-14: the view of an allow list (prediction data, grants nothing) is implied by enrolment too. */
export const ALLOW_SYNC_TOPIC = 'allow-sync';
export const impliedByEnrolment = (topic: string): boolean => topic === ALLOW_SYNC_TOPIC || (LOG_TOPICS as readonly string[]).includes(topic);

export type RightResult = { ok: true } | { ok: false; reason: 'not-allowed'; cause: string; fix: string };

/**
 * May `origin` send `topic` to `receiver`. No manifest means no right. The refusal names the exact admin command (real values; `nameOf` shows names when the
 * caller knows them: the CLI resolves both names and uuids).
 */
export function rightFor(manifest: MessageRightsBody | undefined, origin: string, topic: string, receiver: string, opts: { nameOf?: (uuid: string) => string } = {}): RightResult {
  const entry = manifest?.rights.find((e) => e.receiver === receiver && e.origin === origin);
  if (entry?.topics.includes(topic) === true) {
    return { ok: true };
  }
  const nameOf = opts.nameOf ?? ((u: string) => u);
  return {
    ok: false,
    reason: 'not-allowed',
    cause:
      manifest === undefined
        ? `machine ${nameOf(origin)} may not send the topic ${topic} to ${nameOf(receiver)}: no message-rights manifest is held here`
        : `machine ${nameOf(origin)} may not send the topic ${topic} to ${nameOf(receiver)}: the message-rights manifest (serial ${manifest.serial}) does not list it`,
    fix: `machine admin message-rights allow ${topic} ${nameOf(origin)} ${nameOf(receiver)}`,
  };
}

/** What `next` allows that `current` did not: added topics. Empty for a narrowing. Shown before an admin signs. */
export function messageRightsWidenings(current: MessageRightsBody | undefined, next: MessageRightsBody): string[] {
  const out: string[] = [];
  for (const e of next.rights) {
    const had = current?.rights.find((c) => c.receiver === e.receiver && c.origin === e.origin)?.topics ?? [];
    for (const t of e.topics) {
      if (!had.includes(t)) {
        out.push(`${e.origin} may send ${t} to ${e.receiver}`);
      }
    }
  }
  return out;
}

/** The next entries after `op`, kept sorted and unique. An emptied entry disappears. */
export function applyMessageRight(rights: readonly MessageRightsEntry[], op: { kind: 'allow' | 'remove'; receiver: string; origin: string; topic: string }): MessageRightsEntry[] {
  const out = rights.map((e) => ({ ...e, topics: [...e.topics] }));
  let entry = out.find((e) => e.receiver === op.receiver && e.origin === op.origin);
  if (op.kind === 'allow') {
    if (entry === undefined) {
      entry = { receiver: op.receiver, origin: op.origin, topics: [] };
      out.push(entry);
    }
    if (!entry.topics.includes(op.topic)) {
      entry.topics.push(op.topic);
    }
    entry.topics.sort();
  } else if (entry !== undefined) {
    entry.topics = entry.topics.filter((t) => t !== op.topic);
  }
  return out
    .filter((e) => e.topics.length > 0)
    .sort((a, b) => (`${a.receiver}\0${a.origin}` < `${b.receiver}\0${b.origin}` ? -1 : 1));
}
