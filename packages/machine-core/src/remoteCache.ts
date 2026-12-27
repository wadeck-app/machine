import { isUuid } from './reference.js';
import { parseRequestsListAnswer, type AdminSetView, type ReadRequestsListAnswer } from './requestsList.js';

// The last successful read of the requests and sets of each peer, with its time (MACH-250). When a peer does not answer (it sleeps), the Requests page lists this copy labelled "as of <time>"
// instead of nothing. Display data only: it grants nothing and the peer stays the authority (a live read replaces it). No I/O here; the file store is in machine-cli (remoteCacheStore.ts).

export interface RemoteCacheEntry {
  /** Epoch seconds, this machine's clock, when the read succeeded. */
  at: number;
  answer: ReadRequestsListAnswer;
}

export interface RemoteCacheData {
  v: 1;
  /** By the uuid of the peer. */
  peers: Record<string, RemoteCacheEntry>;
}

const unusable = (why: string): Error =>
  new Error(`remote-requests-cache.json cannot be used (${why}): it only holds the last list of requests read from each machine, nothing secret and nothing that grants a right. Delete <configDir>/remote-requests-cache.json: the next successful read of a machine fills it again`);

/** The error of a file that cannot be used (the store reports an unreadable JSON with it). */
export const unusableRemoteCache = unusable;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Replaces the cached read of `peer` (a newer read wins; a peer is never merged with its older read). */
export function recordRemoteRead(data: RemoteCacheData, peer: string, answer: ReadRequestsListAnswer, now: number): RemoteCacheData {
  return { v: 1, peers: { ...data.peers, [peer]: { at: now, answer } } };
}

/** A set as the strict reader takes it (`parseSetView`): the parsed extras (tool, aliases, entries) are computed again from the manifest when read. */
const setWire = (s: AdminSetView): Record<string, unknown> => ({ id: s.id, peer: s.peer, peerName: s.peerName, digest: s.digest, name: s.name, ...(s.why === undefined ? {} : { why: s.why }), createdAt: s.createdAt, expiresAt: s.expiresAt, declined: s.declined, manifest: s.manifest });

/** The JSON of the file: every answer in the wire form the strict parser of a peer's answer takes again. */
export function remoteCacheToJson(data: RemoteCacheData): unknown {
  return {
    v: 1,
    peers: Object.fromEntries(Object.entries(data.peers).map(([peer, e]) => [peer, { at: e.at, answer: { ...e.answer, ...(e.answer.sets === undefined ? {} : { sets: e.answer.sets.map(setWire) }) } }])),
  };
}

/** The content of `remote-requests-cache.json`, read by the same strict parser as an answer of a peer. Throws with the fix. */
export function parseRemoteCache(raw: unknown): RemoteCacheData {
  if (!isObject(raw) || raw['v'] !== 1 || !isObject(raw['peers'])) {
    throw unusable('unexpected content');
  }
  if (Object.keys(raw).length !== 2) {
    throw unusable('unknown field next to v and peers');
  }
  const peers: Record<string, RemoteCacheEntry> = {};
  for (const [peer, item] of Object.entries(raw['peers'])) {
    if (!isUuid(peer)) {
      throw unusable(`"${peer.slice(0, 40)}" is not the uuid of a machine`);
    }
    if (!isObject(item) || Object.keys(item).length !== 2 || typeof item['at'] !== 'number' || !Number.isSafeInteger(item['at']) || item['at'] <= 0) {
      throw unusable(`the entry of ${peer} is malformed`);
    }
    const answer = item['answer'];
    const id = isObject(answer) && typeof answer['id'] === 'string' ? answer['id'] : '';
    const parsed = parseRequestsListAnswer(answer, id);
    if (!parsed.ok) {
      throw unusable(`the entry of ${peer}: ${parsed.message}`);
    }
    peers[peer] = { at: item['at'], answer: parsed.answer };
  }
  return { v: 1, peers };
}
