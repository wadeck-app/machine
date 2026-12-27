import { DOCUMENT_RETENTION_SECONDS } from '../document.js';
import { BaseReplica, jsonBytes, sigOf } from './strategyBase.js';
import type { Ack, Outcome, Outgoing, ReplicaStrategy, SimDoc, Summary } from './types.js';

// Strategy B: every document carries (origin, seq), a counter per signing machine. A replica keeps, per origin, a contiguous watermark (every seq up to it
// was seen) plus the sparse seqs seen above a hole. NEEDS a signed-format change: `origin` and `seq` in the body, and `ref` + `iat` in the ack.

interface Entry {
  wm: number;
  /** seq -> issuedAt of the document: needed to know when a hole can only be an expired document. */
  ex: Map<number, number>;
}

interface VectorPayload {
  wm: Record<string, [number, number[]]>;
  held: [number, number][];
}

export class WatermarkReplica extends BaseReplica implements ReplicaStrategy {
  readonly name: string = 'watermark';
  readonly twoPhase: boolean = false;
  private readonly vec = new Map<string, Entry>();
  /** Counter of the documents signed by this machine. In a real build it must survive a restore from backup (see replication-algorithm.md, risks). */
  private counter = 0;

  protected stampDoc(doc: SimDoc): SimDoc {
    this.counter++;
    return { ...doc, origin: this.deps.self, seq: this.counter };
  }

  private ref(doc: SimDoc): [string, number] {
    if (doc.origin === undefined || doc.seq === undefined) {
      throw new Error(`watermark strategy: document ${doc.id} has no origin/seq: this strategy needs the signed-format change (origin and seq in the body)`);
    }
    return [doc.origin, doc.seq];
  }

  private isSeen(origin: string, seq: number): boolean {
    const e = this.vec.get(origin);
    return e !== undefined && (seq <= e.wm || e.ex.has(seq));
  }

  private markSeen(origin: string, seq: number, issuedAt: number): void {
    let e = this.vec.get(origin);
    if (e === undefined) {
      e = { wm: 0, ex: new Map() };
      this.vec.set(origin, e);
    }
    if (seq <= e.wm || e.ex.has(seq)) {
      return;
    }
    e.ex.set(seq, issuedAt);
    this.normalize(e);
  }

  private normalize(e: Entry): void {
    while (e.ex.has(e.wm + 1)) {
      e.ex.delete(e.wm + 1);
      e.wm++;
    }
  }

  protected noteSeen(doc: SimDoc): void {
    const [o, s] = this.ref(doc);
    this.markSeen(o, s, doc.issuedAt);
  }

  protected noteAck(ack: Ack): void {
    if (ack.ref === undefined || ack.iat === undefined) {
      throw new Error(`watermark strategy: ack of ${ack.id} has no ref/iat: this strategy needs them in the ack frame`);
    }
    this.markSeen(ack.ref[0], ack.ref[1], ack.iat);
  }

  protected buildAck(doc: SimDoc, outcome: Outcome): Ack {
    const base = { id: doc.id, to: this.deps.self, outcome, exp: doc.expiresAt, iat: doc.issuedAt, ref: this.ref(doc) };
    return { ...base, sig: sigOf(base) };
  }

  knowsDoc(doc: SimDoc): boolean {
    const [o, s] = this.ref(doc);
    return this.isSeen(o, s);
  }

  knowsExtra(_id: string): boolean {
    return false;
  }

  /** A hole below the lowest exception can only hold documents older than it: once that exception is past retention plus margin, so are they. */
  protected gcKnowledge(now: number): number {
    let closed = 0;
    for (const e of this.vec.values()) {
      for (;;) {
        if (e.ex.size === 0) {
          break;
        }
        const lowest = Math.min(...e.ex.keys());
        const issuedAt = e.ex.get(lowest)!;
        if (now - this.deps.skew * 2 <= issuedAt + DOCUMENT_RETENTION_SECONDS) {
          break;
        }
        e.wm = lowest;
        e.ex.delete(lowest);
        this.normalize(e);
        closed++;
      }
    }
    return closed;
  }

  vector(): Record<string, { wm: number; exceptions: number[] }> {
    return Object.fromEntries([...this.vec].sort(([a], [b]) => (a < b ? -1 : 1)).map(([o, e]) => [o, { wm: e.wm, exceptions: [...e.ex.keys()].sort((a, b) => a - b) }]));
  }

  private payload(): VectorPayload {
    const origins = [...this.vec.keys()].sort();
    const wm: VectorPayload['wm'] = {};
    for (const o of origins) wm[o] = [this.vec.get(o)!.wm, [...this.vec.get(o)!.ex.keys()].sort((a, b) => a - b)];
    const held: [number, number][] = [...this.store.values()].map((d): [number, number] => [origins.indexOf(d.origin!), d.seq!]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return { wm, held };
  }

  summary(): Summary {
    return { kind: this.name, payload: this.payload() };
  }

  diff(theirs: Summary): Outgoing {
    const p = theirs.payload as VectorPayload | undefined;
    if (p === undefined) {
      return { docs: [], acks: [] };
    }
    const origins = Object.keys(p.wm).sort();
    const theirHeld = new Set(p.held.map(([i, s]) => `${origins[i]}:${s}`));
    const seenByThem = (o: string, s: number): boolean => {
      const e = p.wm[o];
      return e !== undefined && (s <= e[0] || e[1].includes(s));
    };
    const wanted = [...this.store.values()].filter((d) => !seenByThem(d.origin!, d.seq!)).sort((a, b) => a.issuedAt - b.issuedAt || (a.id < b.id ? -1 : 1));
    const docs = wanted.slice(0, this.deps.maxDocsPerSync);
    const acks = [...this.acks.values()].filter((a) => a.ref !== undefined && theirHeld.has(`${a.ref[0]}:${a.ref[1]}`));
    return { docs, acks, truncated: wanted.length > docs.length };
  }

  knowledgeBytes(): number {
    return jsonBytes(this.payload().wm) + this.acksBytes();
  }

  fingerprint(): string {
    return JSON.stringify([this.payload().wm, [...this.store.keys()].sort(), [...this.acks.keys()].sort()]);
  }
}
