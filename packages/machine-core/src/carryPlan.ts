import { UUID_V4, type DocumentKind } from './document.js';

// Carrier choice at signing time (carriers.md 3.1, D-C1, WP-4). For every document the addressee did not take directly: which answering trusted peers keep a
// copy (at most 8), plus the origin itself. Pure and deterministic: the same input gives the same choice, whatever the order of the candidates.

/** Peer carriers per document (P-4). The origin keeps its own copy in addition. */
export const CARRY_MAX_CARRIERS = 8;

/** Delivery outcomes after which the addressee has the document: nothing to carry. */
const TAKEN = ['installed', 'already-installed'];
/** The addressee could not be reached or could not take it YET: the document is carried. Any other outcome is a content refusal (it would be refused again). */
const CARRIABLE = ['unreachable', 'no-answer', 'peer-too-old', 'deferred'];
/** Kinds never carried in v1 (D-C8): a copy is human-initiated and a carrier would learn which machine holds one. */
const NOT_CARRIED_KINDS: readonly DocumentKind[] = ['admin-key-copy'];

export interface CarryDocInput {
  id: string;
  /** The addressee uuid. */
  to: string;
  kind: DocumentKind;
  /** The outcome of the direct delivery attempt, as the distribution names it (`installed`, `unreachable`, `bad-signature`, ...). */
  outcome: string;
}

export interface CarryCandidate {
  uuid: string;
  /** `delivery`: it took a document just now; `handshake`: it completed a handshake within the window; `none`: it did not answer. */
  answer: 'delivery' | 'handshake' | 'none';
}

export interface CarryPlanInput {
  /** Uuid of the machine that signs. */
  origin: string;
  documents: readonly CarryDocInput[];
  candidates: readonly CarryCandidate[];
  isTrusted: (uuid: string) => boolean;
  isRevoked: (uuid: string) => boolean;
}

export interface CarriedDocument {
  id: string;
  to: string;
  kind: DocumentKind;
  /** The peers to send a `carry-put` to, best first. */
  peers: string[];
  /** The origin itself keeps a copy. */
  origin: string;
  /** Machines that hold the document once the hand-over succeeded: the peers and the origin. */
  holders: number;
  /** True when no peer can be asked: only the origin holds it. */
  noPeer: boolean;
  /** Empty when there is a peer; otherwise the cause and the fix. */
  message: string;
}

export interface SkippedDocument {
  id: string;
  to: string;
  kind: DocumentKind;
  outcome: string;
  reason: 'delivered' | 'refused' | 'not-carried-kind' | 'revoked-addressee';
  message: string;
}

export interface CarryPlan {
  carried: CarriedDocument[];
  skipped: SkippedDocument[];
}

const RANK: Record<CarryCandidate['answer'], number> = { delivery: 0, handshake: 1, none: 2 };

export function chooseCarriers(input: CarryPlanInput): CarryPlan {
  if (!UUID_V4.test(input.origin)) {
    throw new Error(`carry plan: origin must be a machine uuid (lowercase, version 4), got "${input.origin}"`);
  }
  // One entry per candidate, the best answer kept.
  const best = new Map<string, CarryCandidate['answer']>();
  for (const c of input.candidates) {
    if (!UUID_V4.test(c.uuid)) {
      throw new Error(`carry plan: candidate "${c.uuid}" is not a machine uuid (lowercase, version 4)`);
    }
    if (!(c.answer in RANK)) {
      throw new Error(`carry plan: candidate ${c.uuid} has answer "${String(c.answer)}", expected delivery, handshake or none`);
    }
    const known = best.get(c.uuid);
    if (known === undefined || RANK[c.answer] < RANK[known]) {
      best.set(c.uuid, c.answer);
    }
  }
  const eligible = [...best]
    .filter(([uuid, answer]) => answer !== 'none' && uuid !== input.origin && input.isTrusted(uuid) && !input.isRevoked(uuid))
    .sort(([ua, a], [ub, b]) => RANK[a] - RANK[b] || (ua < ub ? -1 : ua > ub ? 1 : 0))
    .map(([uuid]) => uuid);

  const seen = new Set<string>();
  const carried: CarriedDocument[] = [];
  const skipped: SkippedDocument[] = [];
  for (const d of input.documents) {
    if (!UUID_V4.test(d.to)) {
      throw new Error(`carry plan: the addressee "${d.to}" of document ${d.id} is not a machine uuid (lowercase, version 4)`);
    }
    if (seen.has(d.id)) {
      throw new Error(`carry plan: document ${d.id} is listed twice`);
    }
    seen.add(d.id);
    const skip = (reason: SkippedDocument['reason'], message: string): void => {
      skipped.push({ id: d.id, to: d.to, kind: d.kind, outcome: d.outcome, reason, message });
    };
    if (TAKEN.includes(d.outcome)) {
      skip('delivered', `document ${d.id} was taken by ${d.to} (${d.outcome}): nothing to carry`);
    } else if (input.isRevoked(d.to)) {
      skip('revoked-addressee', `${d.to} is revoked: no document is carried for it (the revocation goes to the other machines)`);
    } else if (NOT_CARRIED_KINDS.includes(d.kind)) {
      skip('not-carried-kind', `${d.kind} documents are not carried (a copy is human-initiated): run \`machine admin resend\` again when ${d.to} is online`);
    } else if (!CARRIABLE.includes(d.outcome)) {
      skip('refused', `document ${d.id} was refused by ${d.to} (${d.outcome}): carrying it would be refused again, fix the cause and distribute again`);
    } else {
      const peers = eligible.filter((u) => u !== d.to).slice(0, CARRY_MAX_CARRIERS);
      carried.push({
        id: d.id,
        to: d.to,
        kind: d.kind,
        peers,
        origin: input.origin,
        holders: peers.length + 1,
        noPeer: peers.length === 0,
        message: peers.length === 0 ? `no other machine answered: only this machine holds the document for ${d.to}, run \`machine admin resend\` when another machine is online` : '',
      });
    }
  }
  return { carried, skipped };
}
