import { createHash } from 'node:crypto';
import { BaseReplica, sigOf } from './strategyBase.js';
import type { Ack, Outcome, Outgoing, ReplicaStrategy, SimDoc, Summary } from './types.js';

// Strategy A: the summary is the full set of ids held (or evicted by a quota) plus the ids acked (tombstones, kept until expiry). Nothing to add to the signed format.

interface IdSetPayload {
  held: string[];
  tomb: string[];
}

export class IdSetReplica extends BaseReplica implements ReplicaStrategy {
  readonly name: string = 'id-set';
  readonly twoPhase: boolean = false;
  /** Ids evicted by a quota, with their expiry: announced like held ids so nobody offers them again (otherwise two carriers at quota swap the same copies forever). */
  private readonly evicted = new Map<string, number>();

  protected noteSeen(_doc: SimDoc): void {}
  protected noteAck(_ack: Ack): void {}
  protected noteEvicted(doc: SimDoc): void {
    this.evicted.set(doc.id, doc.expiresAt);
  }
  protected gcKnowledge(now: number): number {
    let n = 0;
    for (const [id, exp] of [...this.evicted]) {
      if (now - this.deps.skew * 2 > exp) {
        this.evicted.delete(id);
        n++;
      }
    }
    return n;
  }
  knowsDoc(doc: SimDoc): boolean {
    return this.evicted.has(doc.id);
  }
  knowsExtra(id: string): boolean {
    return this.evicted.has(id);
  }

  protected buildAck(doc: SimDoc, outcome: Outcome): Ack {
    const base = { id: doc.id, to: this.deps.self, outcome, exp: doc.expiresAt };
    return { ...base, sig: sigOf(base) };
  }

  protected payload(): IdSetPayload {
    return {
      held: [...this.store.keys(), ...this.evicted.keys()].sort(),
      tomb: [...this.acks.keys()].sort(),
    };
  }

  summary(): Summary {
    return { kind: this.name, payload: this.payload() };
  }

  diff(theirs: Summary): Outgoing {
    const p = theirs.payload as IdSetPayload | undefined;
    if (p === undefined) {
      return { docs: [], acks: [] };
    }
    const theirHeld = new Set(p.held);
    const theirTomb = new Set(p.tomb);
    const wanted = [...this.store.values()].filter((d) => !theirHeld.has(d.id) && !theirTomb.has(d.id)).sort((a, b) => a.issuedAt - b.issuedAt || (a.id < b.id ? -1 : 1));
    const docs = wanted.slice(0, this.deps.maxDocsPerSync);
    const acks = [...this.acks.values()].filter((a) => !theirTomb.has(a.id));
    return { docs, acks, truncated: wanted.length > docs.length };
  }

  knowledgeBytes(): number {
    return this.acksBytes() + [...this.evicted.keys()].length * 25;
  }

  fingerprint(): string {
    const p = this.payload();
    return JSON.stringify([p.held, p.tomb]);
  }
}

/** Hybrid D: the same sets, but the first message is a 22-character digest of them; the sets travel only when the digests differ. */
export class DigestIdSetReplica extends IdSetReplica {
  readonly name: string = 'id-set+digest';

  private digest(): string {
    return createHash('sha256').update(this.fingerprint()).digest('base64url').slice(0, 22);
  }

  summary(): Summary {
    return { kind: this.name, digest: this.digest() };
  }

  refine(_mine: Summary, _theirs: Summary): Summary {
    return { kind: this.name, digest: this.digest(), payload: this.payload() };
  }
}
