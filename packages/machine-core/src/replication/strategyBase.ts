import { createHash } from 'node:crypto';
import type { Ack, AcceptResult, ApplyOutcome, Counters, GcReport, Outcome, Outgoing, SimDoc, StrategyDeps, Summary } from './types.js';

// What every strategy shares: the bounded store of document copies, acknowledgement checking, quotas, expiry. A strategy adds only HOW it knows
// what it has seen and HOW it tells a peer (summary / diff). Pure: the clock comes in through `deps.now`.

const REPLACEABLE = new Set(['policy', 'revocation', 'aliases', 'self-registration']);

/** Stands for the Ed25519 signature of the addressee identity key: 86 characters like the real one, computable only from the fields. */
export function sigOf(a: Pick<Ack, 'id' | 'to' | 'outcome' | 'exp' | 'iat' | 'ref' | 'parents'>): string {
  const text = JSON.stringify([a.id, a.to, a.outcome, a.exp, a.iat ?? null, a.ref ?? null, a.parents ?? null]);
  const one = createHash('sha256').update(text).digest('base64url');
  const two = createHash('sha256').update(`2${text}`).digest('base64url').slice(0, 43);
  return one + two;
}

export const verifyAck = (a: Ack): boolean => a.sig === sigOf(a);

/** Identity of an ack as a node of a DAG / as an id in an offer: the start of its signature. */
export const ackNodeId = (ack: Ack): string => ack.sig.slice(0, 22);

/** Bytes the optional fields of a document add to the signed body (what a format change would cost per document). */
export function extraBytes(doc: SimDoc): number {
  const extra: Record<string, unknown> = {};
  if (doc.origin !== undefined) {
    extra['origin'] = doc.origin;
    extra['seq'] = doc.seq;
  }
  if (doc.parents !== undefined) {
    extra['parents'] = doc.parents;
  }
  return Object.keys(extra).length === 0 ? 0 : Buffer.byteLength(JSON.stringify(extra));
}

export const docBytes = (doc: SimDoc): number => doc.size + extraBytes(doc);
export const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

export abstract class BaseReplica {
  abstract readonly name: string;
  abstract readonly twoPhase: boolean;
  readonly counters: Counters = { evicted: 0, rejectedAcks: 0, droppedUnacked: 0, replacedNewer: 0 };
  /** Copies of documents that are neither acked nor expired (for others, or for this machine while a policy waits for its base). */
  protected readonly store = new Map<string, SimDoc>();
  protected readonly everStored = new Map<string, SimDoc>();
  /** Verified acknowledgements by document id, kept until the document expired. */
  protected readonly acks = new Map<string, Ack>();
  private revision = 0;
  private readonly ownAckLog: Ack[] = [];

  ownAcks(): Ack[] {
    return this.ownAckLog;
  }

  constructor(protected readonly deps: StrategyDeps) {}

  abstract summary(): Summary;
  abstract diff(theirs: Summary): Outgoing;
  abstract knowsExtra(id: string): boolean;
  /** The strategy knows this exact document (seen before, acked, or pruned) even though it holds no copy. */
  abstract knowsDoc(doc: SimDoc): boolean;
  abstract knowledgeBytes(): number;
  abstract fingerprint(): string;
  /** Hook: a document was stored, removed, acked. */
  protected onChange(): void {
    this.revision++;
  }
  /** Strategy hook before a received document is stored (record in the seen structure). */
  protected abstract noteSeen(doc: SimDoc): void;
  protected abstract noteAck(ack: Ack): void;
  protected abstract gcKnowledge(now: number): number;
  /** Hook: a copy was evicted by a quota. A strategy that forgets it would be offered the same document again and again (a livelock at the quota). */
  protected noteEvicted(_doc: SimDoc): void {}
  protected abstract buildAck(doc: SimDoc, outcome: Outcome): Ack;

  version(): number {
    return this.revision;
  }

  stamp(doc: SimDoc): SimDoc {
    const stamped = this.stampDoc(doc);
    this.accept(stamped);
    return stamped;
  }

  protected stampDoc(doc: SimDoc): SimDoc {
    return doc;
  }

  knows(id: string): boolean {
    return this.store.has(id) || this.acks.has(id) || this.knowsExtra(id);
  }

  acked(id: string): boolean {
    return this.acks.has(id);
  }

  /** The signed acks kept for forwarding (a tombstone must stay a full signed ack: a bare id could not be forwarded or verified). */
  protected acksBytes(): number {
    let n = 0;
    for (const a of this.acks.values()) n += jsonBytes(a);
    return n;
  }

  held(): SimDoc[] {
    return [...this.store.values()];
  }

  heldBytes(): number {
    let n = 0;
    for (const d of this.store.values()) n += docBytes(d);
    return n;
  }

  everSeen(): SimDoc[] {
    return [...this.everStored.values()];
  }

  protected expired(doc: { expiresAt: number }): boolean {
    return this.deps.now() - this.deps.skew > doc.expiresAt;
  }

  ack(doc: SimDoc, outcome: Outcome): Ack {
    const existing = this.acks.get(doc.id);
    if (existing !== undefined) {
      return existing;
    }
    const ack = this.buildAck(doc, outcome);
    this.ownAckLog.push(ack);
    this.acks.set(doc.id, ack);
    this.store.delete(doc.id);
    this.noteAck(ack);
    this.onChange();
    return ack;
  }

  accept(item: SimDoc | Ack): AcceptResult {
    return 'sig' in item ? this.acceptAck(item) : this.acceptDoc(item);
  }

  private acceptAck(ack: Ack): AcceptResult {
    if (!verifyAck(ack)) {
      this.counters.rejectedAcks++;
      return { status: 'ack-rejected' };
    }
    if (this.deps.now() - this.deps.skew * 2 > ack.exp) {
      return { status: 'expired' };
    }
    if (this.acks.has(ack.id)) {
      return { status: 'ack-dup' };
    }
    this.acks.set(ack.id, ack);
    this.store.delete(ack.id);
    this.noteAck(ack);
    this.onChange();
    return { status: 'ack-applied' };
  }

  private acceptDoc(doc: SimDoc): AcceptResult {
    if (this.expired(doc)) {
      return { status: 'expired' };
    }
    if (this.acks.has(doc.id)) {
      return { status: 'known' };
    }
    if (this.store.has(doc.id)) {
      return { status: 'dup' };
    }
    if (doc.to === this.deps.self) {
      if (this.knowsDoc(doc)) {
        return { status: 'known' };
      }
      this.everStored.set(doc.id, doc);
      this.noteSeen(doc);
      const outcome: ApplyOutcome = this.deps.deliver(doc);
      if (outcome === 'expired') {
        return { status: 'expired' };
      }
      if (outcome === 'pending') {
        this.store.set(doc.id, doc);
        this.onChange();
        return { status: 'delivered', outcome };
      }
      this.ack(doc, outcome);
      return { status: 'delivered', outcome };
    }
    if (this.knowsDoc(doc)) {
      return { status: 'known' };
    }
    return this.storeForOthers(doc);
  }

  private storeForOthers(doc: SimDoc): AcceptResult {
    if (this.deps.replaceNewer && REPLACEABLE.has(doc.kind)) {
      for (const old of this.store.values()) {
        if (old.to !== doc.to || old.kind !== doc.kind) {
          continue;
        }
        if (old.issuedAt >= doc.issuedAt) {
          this.counters.replacedNewer++;
          this.everStored.set(doc.id, doc);
          this.noteSeen(doc);
          return { status: 'refused' };
        }
        this.store.delete(old.id);
        this.counters.replacedNewer++;
      }
    }
    this.everStored.set(doc.id, doc);
    this.noteSeen(doc);
    this.store.set(doc.id, doc);
    const refused = this.enforceQuotas(doc);
    this.onChange();
    return { status: refused ? 'refused' : 'stored' };
  }

  /** Evicts until the quotas hold. Order: unknown addressees first, then the oldest issuedAt. Returns true when the new document itself was evicted. */
  private enforceQuotas(fresh: SimDoc): boolean {
    const q = this.deps.quotas;
    let freshEvicted = false;
    const victimOf = (pool: SimDoc[]): SimDoc => {
      const rank = (d: SimDoc): [number, number, string] => [this.deps.isKnown(d.to) ? 1 : 0, d.issuedAt, d.id];
      return [...pool].sort((a, b) => {
        const ra = rank(a);
        const rb = rank(b);
        return ra[0] - rb[0] || ra[1] - rb[1] || (ra[2] < rb[2] ? -1 : 1);
      })[0]!;
    };
    const evict = (d: SimDoc): void => {
      this.store.delete(d.id);
      this.counters.evicted++;
      this.noteEvicted(d);
      if (d.id === fresh.id) {
        freshEvicted = true;
      }
    };
    for (;;) {
      const forAddressee = [...this.store.values()].filter((d) => d.to === fresh.to);
      if (forAddressee.length > q.perAddressee) {
        evict(victimOf(forAddressee));
        continue;
      }
      if (this.store.size > q.total || this.heldBytes() > q.bytes) {
        evict(victimOf([...this.store.values()]));
        continue;
      }
      return freshEvicted;
    }
  }

  gc(now: number): GcReport {
    let droppedDocs = 0;
    for (const d of [...this.store.values()]) {
      if (now - this.deps.skew > d.expiresAt) {
        this.store.delete(d.id);
        droppedDocs++;
      }
    }
    let droppedKnowledge = 0;
    for (const a of [...this.acks.values()]) {
      // Safe by construction: the acceptance test above refuses a document once `now - skew > expiresAt`, on the same clock; two skews of margin cover the ack forwarding.
      if (now - this.deps.skew * 2 > a.exp) {
        this.acks.delete(a.id);
        droppedKnowledge++;
      }
    }
    droppedKnowledge += this.gcKnowledge(now);
    if (droppedDocs + droppedKnowledge > 0) {
      this.onChange();
    }
    return { droppedDocs, droppedKnowledge };
  }
}
