import { BaseReplica, ackNodeId, jsonBytes, sigOf } from './strategyBase.js';
import type { Ack, Outcome, Outgoing, ReplicaStrategy, SimDoc, Summary } from './types.js';

// Strategy C: a Merkle DAG. Every document names `parents`, the ids of the heads known to the signing machine; every ack is a node too, signed by the addressee
// with its own heads as parents. The summary is the set of heads. NEEDS a signed-format change: `parents` in the document body and in the ack frame.

interface DagNode {
  id: string;
  kind: 'doc' | 'ack';
  parents: string[];
  exp: number;
}


export class DagReplica extends BaseReplica implements ReplicaStrategy {
  readonly name: string = 'dag';
  /** `diff` cuts at the closure of the peer heads it knows: it can over-send, so ids are offered first and the peer wants only what it lacks. */
  readonly twoPhase: boolean = true;
  private readonly nodes = new Map<string, DagNode>();
  private readonly ackNodes = new Map<string, Ack>();

  /** Ids with no known child: the frontier of what this replica knows. */
  heads(): string[] {
    const referenced = new Set<string>();
    for (const n of this.nodes.values()) for (const p of n.parents) referenced.add(p);
    return [...this.nodes.keys()].filter((id) => !referenced.has(id)).sort();
  }

  private closure(ids: string[]): Set<string> {
    const seen = new Set<string>();
    const stack = ids.filter((id) => this.nodes.has(id));
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      for (const p of this.nodes.get(id)!.parents) if (this.nodes.has(p) && !seen.has(p)) {
        stack.push(p);
      }
    }
    return seen;
  }

  /** Neither is an ancestor of the other: they were signed without knowing each other (two partitions, or a stale machine). */
  concurrent(a: string, b: string): boolean {
    if (a === b || !this.nodes.has(a) || !this.nodes.has(b)) {
      return false;
    }
    return !this.closure([a]).has(b) && !this.closure([b]).has(a);
  }

  protected stampDoc(doc: SimDoc): SimDoc {
    return { ...doc, parents: this.heads() };
  }

  private parentsOf(doc: SimDoc): string[] {
    if (doc.parents === undefined) {
      throw new Error(`dag strategy: document ${doc.id} has no parents: this strategy needs the signed-format change (parents in the body)`);
    }
    return doc.parents;
  }

  protected noteSeen(doc: SimDoc): void {
    this.nodes.set(doc.id, { id: doc.id, kind: 'doc', parents: this.parentsOf(doc), exp: doc.expiresAt });
  }

  protected noteAck(ack: Ack): void {
    if (ack.parents === undefined) {
      throw new Error(`dag strategy: ack of ${ack.id} has no parents: this strategy needs them in the ack frame`);
    }
    const id = ackNodeId(ack);
    this.nodes.set(id, { id, kind: 'ack', parents: ack.parents, exp: ack.exp });
    this.ackNodes.set(id, ack);
  }

  protected buildAck(doc: SimDoc, outcome: Outcome): Ack {
    const base = { id: doc.id, to: this.deps.self, outcome, exp: doc.expiresAt, parents: this.heads() };
    return { ...base, sig: sigOf(base) };
  }

  knowsDoc(doc: SimDoc): boolean {
    return this.nodes.has(doc.id);
  }

  knowsExtra(id: string): boolean {
    return this.nodes.has(id);
  }

  protected gcKnowledge(now: number): number {
    let n = 0;
    for (const node of [...this.nodes.values()]) {
      if (now - this.deps.skew * 2 > node.exp) {
        this.nodes.delete(node.id);
        this.ackNodes.delete(node.id);
        n++;
      }
    }
    return n;
  }

  summary(): Summary {
    return { kind: this.name, payload: { heads: this.heads() } };
  }

  diff(theirs: Summary): Outgoing {
    const p = theirs.payload as { heads: string[] } | undefined;
    if (p === undefined) {
      return { docs: [], acks: [] };
    }
    const known = this.closure(p.heads);
    const docs: SimDoc[] = [];
    const acks: Ack[] = [];
    for (const n of this.nodes.values()) {
      if (known.has(n.id)) {
        continue;
      }
      if (n.kind === 'ack') {
        const a = this.ackNodes.get(n.id);
        if (a !== undefined) {
          acks.push(a);
        }
      } else {
        const d = this.store.get(n.id);
        if (d !== undefined) {
          docs.push(d);
        }
      }
    }
    docs.sort((a, b) => a.issuedAt - b.issuedAt || (a.id < b.id ? -1 : 1));
    // No cap here: the peer answers the offer with what it lacks, and the per-session cap applies to that answer (a cap before the filter could keep offering known ids forever).
    return { docs, acks };
  }

  knowledgeBytes(): number {
    let n = this.acksBytes();
    for (const node of this.nodes.values()) if (node.kind === 'doc') {
      n += jsonBytes([node.id, node.parents, node.exp]);
    }
    return n;
  }

  fingerprint(): string {
    return JSON.stringify([this.heads(), [...this.store.keys()].sort()]);
  }
}
