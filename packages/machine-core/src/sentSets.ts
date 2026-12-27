import type { Json } from './canonical.js';
import { allowSetDigest, manifestOfWire, manifestToWire } from './allowSet.js';
import type { Manifest } from './manifest.js';
import { isUuid } from './reference.js';

// The send-time store (MACH-250): the allow sets THIS machine asked a peer to keep, written BEFORE the peer is read or even reached. The peer holds the live set
// (allow-sets.json there); this copy exists so that a peer that sleeps never hides from its owner what was asked of it. Display data and the starting selection only: it
// grants nothing, and the page only lists it as "as of <time>" or "pending delivery". No I/O here; the file store is in machine-cli (sentSetsStore.ts).

export const MAX_SENT_SETS = 50;

export type SentSetState = 'pending-delivery' | 'delivered';

export interface SentSet {
  /** The id of the request that carried the manifest (the peer answers with it). */
  id: string;
  target: string;
  targetName: string;
  state: SentSetState;
  /** The id the PEER gave the set when it answered: what Allow and Deny name on that machine. Absent: not answered yet, or nothing was stored (all already allowed). */
  setId?: string;
  name: string;
  why?: string;
  digest: string;
  sentAt: number;
  deliveredAt?: number;
  expiresAt: number;
  /** The manifest in wire form, validated when recorded and again when read. */
  manifest: Json;
}

export interface SentSetsData {
  v: 1;
  sent: SentSet[];
}

const KEYS = ['id', 'target', 'targetName', 'state', 'name', 'digest', 'sentAt', 'expiresAt', 'manifest'];
const OPTIONAL = ['setId', 'why', 'deliveredAt'];

const unusable = (why: string): Error =>
  new Error(`sent-sets.json cannot be used (${why}): it holds the sets of commands this machine asked other machines for, nothing secret and nothing that grants a right. Delete <configDir>/sent-sets.json: the peers keep their own copy, and \`machine batch-allow <machine> --manifest <file|->\` sends the manifest again`);

/** The error of a file that cannot be used (the store reports an unreadable JSON with it). */
export const unusableSentSets = unusable;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEpoch = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The content of `sent-sets.json`, checked as strictly as the file of the sets a machine holds. Throws with the fix. */
export function parseSentSetsData(raw: unknown): SentSetsData {
  if (!isObject(raw) || raw['v'] !== 1 || !Array.isArray(raw['sent'])) {
    throw unusable('unexpected content');
  }
  if (Object.keys(raw).length !== 2) {
    throw unusable('unknown field next to v and sent');
  }
  if (raw['sent'].length > MAX_SENT_SETS) {
    throw unusable(`${raw['sent'].length} records, at most ${MAX_SENT_SETS}`);
  }
  const sent = (raw['sent'] as unknown[]).map((item, i): SentSet => {
    const at = `record ${i + 1}`;
    if (!isObject(item)) {
      throw unusable(`${at} is not an object`);
    }
    for (const key of Object.keys(item)) if (!KEYS.includes(key) && !OPTIONAL.includes(key)) {
      throw unusable(`${at} has an unknown field "${key.slice(0, 40)}"`);
    }
    for (const key of KEYS) if (!(key in item)) {
      throw unusable(`${at} lacks "${key}"`);
    }
    if (typeof item['id'] !== 'string' || !isUuid(item['id']) || typeof item['target'] !== 'string' || !isUuid(item['target'])) {
      throw unusable(`${at} has an id or a target that is not a UUID`);
    }
    if (typeof item['targetName'] !== 'string' || item['targetName'].length === 0 || item['targetName'].length > 100) {
      throw unusable(`${at} has a bad targetName`);
    }
    if (item['state'] !== 'pending-delivery' && item['state'] !== 'delivered') {
      throw unusable(`${at} has a state that is neither pending-delivery nor delivered`);
    }
    if (item['setId'] !== undefined && (typeof item['setId'] !== 'string' || !isUuid(item['setId']))) {
      throw unusable(`${at} has a setId that is not a UUID`);
    }
    if (item['why'] !== undefined && typeof item['why'] !== 'string') {
      throw unusable(`${at} has a why that is not a text`);
    }
    if (!isEpoch(item['sentAt']) || !isEpoch(item['expiresAt']) || (item['deliveredAt'] !== undefined && !isEpoch(item['deliveredAt']))) {
      throw unusable(`${at} has bad dates`);
    }
    const parsed = manifestOfWire(item['manifest']);
    if (!parsed.ok) {
      throw unusable(`${at}: ${parsed.message}`);
    }
    if (allowSetDigest(parsed.manifest) !== item['digest']) {
      throw unusable(`${at}: its digest does not match its manifest`);
    }
    if (item['name'] !== parsed.manifest.name) {
      throw unusable(`${at}: its name does not match its manifest`);
    }
    return {
      id: item['id'],
      target: item['target'],
      targetName: item['targetName'],
      state: item['state'],
      ...(item['setId'] === undefined ? {} : { setId: item['setId'] as string }),
      name: item['name'] as string,
      ...(item['why'] === undefined ? {} : { why: item['why'] as string }),
      digest: item['digest'] as string,
      sentAt: item['sentAt'],
      ...(item['deliveredAt'] === undefined ? {} : { deliveredAt: item['deliveredAt'] as number }),
      expiresAt: item['expiresAt'],
      manifest: manifestToWire(parsed.manifest),
    };
  });
  return { v: 1, sent };
}

export interface RecordSentInput {
  requestId: string;
  target: { uuid: string; name: string };
  manifest: Manifest;
  /** Seconds the target keeps the set (`--ttl`). */
  ttl: number;
  why?: string;
  now: number;
}

/**
 * Records a request about to be sent, as pending delivery. The same manifest for the same target replaces the earlier record (the target dedupes by digest too). Expired records
 * make room first; a store full of live ones refuses with the fix (nothing is dropped silently).
 */
export function recordSentSet(data: SentSetsData, input: RecordSentInput): SentSetsData {
  const digest = allowSetDigest(input.manifest);
  const kept = data.sent.filter((s) => s.expiresAt > input.now && !(s.target === input.target.uuid && s.digest === digest));
  if (kept.length >= MAX_SENT_SETS) {
    throw new Error(`sent-sets.json already holds ${kept.length} live records (at most ${MAX_SENT_SETS}): nothing was sent. Withdraw sets that are no longer needed (\`machine batch-allow <machine> --withdraw <set id>\`), wait for them to expire, or delete <configDir>/sent-sets.json (the peers keep their own copy)`);
  }
  const record: SentSet = {
    id: input.requestId,
    target: input.target.uuid,
    targetName: input.target.name,
    state: 'pending-delivery',
    name: input.manifest.name,
    ...(input.why === undefined ? {} : { why: input.why }),
    digest,
    sentAt: input.now,
    expiresAt: input.now + input.ttl,
    manifest: manifestToWire(input.manifest),
  };
  return { v: 1, sent: [...kept, record] };
}

/** The peer answered the request `requestId`: the record is delivered (with the set id the peer gave it, when it stored one). Another id changes nothing (a newer ask replaced the record). */
export function markSentSetDelivered(data: SentSetsData, input: { requestId: string; setId?: string; now: number }): SentSetsData {
  if (!data.sent.some((s) => s.id === input.requestId)) {
    return data;
  }
  return { v: 1, sent: data.sent.map((s) => (s.id === input.requestId ? { ...s, state: 'delivered' as const, deliveredAt: input.now, ...(input.setId === undefined ? {} : { setId: input.setId }) } : s)) };
}

/** The record in the shape the strict set reader of the page takes (`parseSetView`): this machine is the asker. */
export function sentSetView(s: SentSet, self: { uuid: string; name: string }): Record<string, unknown> {
  return {
    id: s.setId ?? s.id,
    peer: self.uuid,
    peerName: self.name,
    digest: s.digest,
    name: s.name,
    ...(s.why === undefined ? {} : { why: s.why }),
    createdAt: s.sentAt,
    expiresAt: s.expiresAt,
    declined: [],
    manifest: s.manifest,
  };
}

/** The peer answered with a refusal: it holds nothing for this request, so nothing is pending delivery any more. */
export function dropSentSet(data: SentSetsData, requestId: string): SentSetsData {
  return data.sent.some((s) => s.id === requestId) ? { v: 1, sent: data.sent.filter((s) => s.id !== requestId) } : data;
}
