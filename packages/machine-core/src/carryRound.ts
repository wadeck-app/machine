import { CARRY_HAVE_MAX_HELD, buildCarryPut, type CarryPutFrame, type CarryStore } from './carry.js';
import type { CarryAck } from './carryAck.js';
import { buildCarryHave, type CarryHaveFrame } from './carryWire.js';
import { buildDeliverDocument, type DeliverDocumentFrame } from './documentDelivery.js';
import type { DocumentKind, SignedDocument } from './document.js';

// The planner of one carrier hand-over round (carriers.md 3.3, WP-3): given the local store and the `carry-have` of the peer, which frames to send and which
// documents to ask for. Pure: no I/O, no clock, no randomness; the same input gives the same plan. The caller (dialer or listener) performs it.
//
// Both sides run the same code, so after a session the pair holds the union (bounded). A document whose addressee IS the peer goes through
// `deliver-document` (the applier of the peer runs at once); any other goes through `carry-put`.

/** Documents pushed per session and per direction (carriers.md 3.3 step 3). */
export const CARRY_ROUND_MAX_PUSH = 32;
/** Documents asked for per session (step 4). */
export const CARRY_ROUND_MAX_WANT = 32;

/** What the selection needs to know of a held document. */
export interface RoundDocView {
  id: string;
  to: string;
  issuedAt: number;
}

const requireMax = (name: string, max: number): void => {
  if (!Number.isSafeInteger(max) || max <= 0) {
    throw new Error(`carry round: max for ${name} must be a positive integer, got ${String(max)}`);
  }
};

/**
 * What to push: the local documents the peer neither holds nor has acknowledged. Order: the documents addressed to the peer first (they install at once),
 * then the oldest `issuedAt` first (a policy chain arrives in order), then the id (stable). An ack covers only the (addressee, id) it names.
 */
export function selectPush<T extends RoundDocView>(input: {
  peer: string;
  local: readonly T[];
  peerHeld: ReadonlySet<string>;
  peerAcked: ReadonlyArray<{ to: string; id: string }>;
  max: number;
}): { selected: T[]; truncated: boolean } {
  requireMax('push', input.max);
  const acked = new Set(input.peerAcked.map((a) => `${a.to}:${a.id}`));
  const wanted = input.local
    .filter((d) => !input.peerHeld.has(d.id) && !acked.has(`${d.to}:${d.id}`))
    .sort((a, b) => Number(b.to === input.peer) - Number(a.to === input.peer) || a.issuedAt - b.issuedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { selected: wanted.slice(0, input.max), truncated: wanted.length > input.max };
}

/** What to ask for: the ids the peer listed (in its order) that `lacks` says this machine neither holds nor knows, at most `max`. */
export function selectWant(input: { peerHeld: readonly string[]; lacks: (id: string) => boolean; max: number }): { selected: string[]; truncated: boolean } {
  requireMax('want', input.max);
  const wanted = input.peerHeld.filter((id) => input.lacks(id));
  return { selected: wanted.slice(0, input.max), truncated: wanted.length > input.max };
}

/**
 * Our `carry-have` for a session with `peer`: the ids we hold with the documents addressed to the peer FIRST (the peer reads the list in order and asks for
 * its own documents first; an id alone does not say who it is for), then the most recent, at most 128; plus our 128 most recent signed acks.
 */
export function carryHaveFor(store: CarryStore, peer: string): CarryHaveFrame {
  const inventory = store.inventory();
  const offered = new Map(store.offer().map((d) => [d.body.id, d]));
  const mine = [...offered.values()].filter((d) => d.body.to === peer).sort((a, b) => b.body.issuedAt - a.body.issuedAt || (a.body.id < b.body.id ? -1 : 1));
  const mineIds = new Set(mine.map((d) => d.body.id));
  const held = [...mine.map((d) => d.body.id), ...inventory.held.filter((id) => !mineIds.has(id))].slice(0, CARRY_HAVE_MAX_HELD);
  return buildCarryHave({ held, acks: inventory.acks });
}

export interface RoundPush {
  id: string;
  to: string;
  kind: DocumentKind;
  frame: DeliverDocumentFrame | CarryPutFrame;
}

export interface RoundAckReport {
  /** Copies dropped here because the addressee acknowledged them. */
  dropped: number;
  /** Acks remembered for a document this machine does not hold (it is not stored if it arrives later). */
  tombstoned: number;
  /** Acks this machine already knew (not a problem, counted only). */
  known: number;
  /** Acks that were not applied, with the reason (never silent): the copy stays until it expires. */
  ignored: Array<{ reason: 'invalid' | 'unverifiable' | 'expired'; message: string }>;
}

export type CarryRoundPlan =
  | { status: 'refused'; reason: 'revoked-peer'; message: string }
  | { status: 'planned'; acks: RoundAckReport; push: RoundPush[]; want: string[]; truncated: { push: boolean; want: boolean } };

export interface CarryRoundInput {
  store: CarryStore;
  /** Uuid of the authenticated peer of the session. */
  peer: string;
  /** True when this machine knows the peer as revoked: nothing is planned (a revoked peer is closed before any carry frame, T-159). */
  isRevokedPeer: boolean;
  /** The parsed `carry-have` of the peer. */
  theirHave: { held: readonly string[]; acks: readonly CarryAck[] };
  /** Identity public key of the registration this machine holds for a uuid (carriers.md 3.5). */
  identityKeyOf: (uuid: string) => string | undefined;
}

/**
 * Step 2 to 4 of the hand-over. Applies the peer acks to the store (the one mutation: a verified ack drops the copy and keeps a tombstone), then lists the
 * documents to push (at most 32) and to ask for (at most 32). Never plans anything for a revoked peer.
 */
export function planCarryRound(input: CarryRoundInput): CarryRoundPlan {
  const { store, peer, theirHave } = input;
  if (input.isRevokedPeer) {
    return { status: 'refused', reason: 'revoked-peer', message: `carry round: ${peer} is revoked on this machine, so no document is sent to it nor asked from it; the session must be closed (fix: nothing to do, the revocation is final until the admin signs a new registration)` };
  }
  const acks: RoundAckReport = { dropped: 0, tombstoned: 0, known: 0, ignored: [] };
  const peerAcked: Array<{ to: string; id: string }> = [];
  for (const ack of theirHave.acks) {
    const r = store.applyAck(ack, input.identityKeyOf);
    if (r.status === 'dropped') {
      acks.dropped += 1;
    } else if (r.status === 'tombstoned') {
      acks.tombstoned += 1;
    } else if (r.reason === 'duplicate') {
      acks.known += 1;
    } else {
      acks.ignored.push({ reason: r.reason, message: r.message });
      continue;
    }
    // A verified ack, new or already known, covers (addressee, id) for the peer.
    peerAcked.push({ to: ack.to, id: ack.id });
  }

  const local = store.offer().map((d: SignedDocument) => ({ id: d.body.id, to: d.body.to, kind: d.body.kind, issuedAt: d.body.issuedAt, document: d }));
  const pushed = selectPush({ peer, local, peerHeld: new Set(theirHave.held), peerAcked, max: CARRY_ROUND_MAX_PUSH });
  const push: RoundPush[] = pushed.selected.map((d) => ({
    id: d.id,
    to: d.to,
    kind: d.kind,
    frame: d.to === peer ? buildDeliverDocument(d.document) : buildCarryPut(d.document),
  }));

  const knownAcks = new Set(store.acks().map((a) => a.id));
  const evicted = new Set(store.evictedIds());
  const wanted = selectWant({ peerHeld: theirHave.held, lacks: (id) => !store.has(id) && !knownAcks.has(id) && !evicted.has(id), max: CARRY_ROUND_MAX_WANT });

  return { status: 'planned', acks, push, want: wanted.selected, truncated: { push: pushed.truncated, want: wanted.truncated } };
}
