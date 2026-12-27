import type { DocumentKind } from '../document.js';
import { Applier, type Conflict, type InstalledState } from './applier.js';
import { ackNodeId, docBytes, jsonBytes } from './strategyBase.js';
import { makeDoc } from './timelines.js';
import type { Ack, Counters, Inner, Outcome, Outgoing, Quotas, ReplicaStrategy, SimDoc, StrategyFactory, Summary } from './types.js';

// Deterministic simulator of peer-carried document replication. Inputs: a connectivity timeline and a message timeline. Everything else (when
// two machines synchronise, what they exchange) is the strategy under test. No randomness, no real clock, no I/O.

export type ConnEvent =
  | { t: number; type: 'wake'; node: string }
  | { t: number; type: 'sleep'; node: string }
  | { t: number; type: 'link'; a: string; b: string }
  | { t: number; type: 'unlink'; a: string; b: string };

export interface MsgEvent {
  t: number;
  /** The machine that signs. It must be awake. */
  by: string;
  to: string;
  kind: DocumentKind;
  inner: Inner;
  ttl?: number;
  size?: number;
  salt?: string;
  /** The same signed document is also handed straight to `at` at time `t` (direct delivery, relay inbox, a replay): it waits there if the machine sleeps. */
  arrivals?: { t: number; at: string }[];
}

export interface Hostile {
  /** Sends acks with an invalid signature for every document it ever saw. */
  forgeAcks?: boolean;
  /** Sends every document it ever saw, ignoring what the peer already has (expired, acked, replaced). */
  replay?: boolean;
  /** Accepts and never sends. */
  drop?: boolean;
}

export interface SimConfig {
  machines: string[];
  strategy: StrategyFactory;
  /** none: any link synchronises. pinned: both sides must have the other registration installed. presented: the other side shows an admin-signed registration at the handshake (NOT today's behaviour, see the study). */
  trust: 'none' | 'pinned' | 'presented';
  initialTrust?: [string, string][];
  /** presented: when each machine registration exists (default 0). */
  registeredAt?: Record<string, number>;
  initial?: { awake?: string[]; links?: [string, string][] };
  skew?: number;
  periodSeconds?: number;
  horizon?: number;
  quotas?: Partial<Quotas>;
  replaceNewer?: boolean;
  maxDocsPerSync?: number;
  aliasTie?: 'first' | 'rank';
  policyConflict?: 'first' | 'rank-replace';
  clockOffsets?: Record<string, number>;
  hostile?: Record<string, Hostile>;
}

export interface SyncRecord {
  t: number;
  a: string;
  b: string;
  frames: number;
  bytes: { summary: number; offer: number; docs: number; acks: number };
  docs: number;
  acks: number;
}

export interface NodeFinal {
  awake: boolean;
  installed: InstalledState;
  handled: Record<string, Outcome>;
  held: string[];
  heldBytes: number;
  knowledgeBytes: number;
  fingerprint: string;
  conflicts: Conflict[];
  counters: Counters;
  pending: boolean;
  pendingIds: string[];
  /** Documents installed, with how many times (each must be 1). */
  installs: Record<string, number>;
}

export interface Metrics {
  syncs: number;
  refusedLinks: number;
  frames: number;
  bytes: { summary: number; offer: number; docs: number; acks: number; total: number };
  docsSent: number;
  acksSent: number;
  duplicates: number;
  maxHeldDocs: number;
  maxStoredBytes: number;
  avgStoredBytes: number;
  avgHeldDocs: number;
  lastChangeAt: number;
  lastIssueAt: number;
  idleSync: { frames: number; bytes: number; docs: number };
  syncLog: SyncRecord[];
}

export interface SimResult {
  nodes: Record<string, NodeFinal>;
  metrics: Metrics;
  issued: SimDoc[];
}

const DEFAULT_QUOTAS: Quotas = { perAddressee: 32, total: 256, bytes: 4 * 1024 * 1024 };

class SimNode {
  awake = false;
  readonly applier: Applier;
  readonly strat: ReplicaStrategy;
  /** Documents handed straight to this machine while it slept (relay inbox). */
  readonly inbox: SimDoc[] = [];

  constructor(
    readonly id: string,
    readonly offset: number,
    readonly clock: { t: number },
    cfg: SimConfig,
    trusted: string[],
  ) {
    this.applier = new Applier({ self: id, trusted, ...(cfg.skew !== undefined ? { skew: cfg.skew } : {}), ...(cfg.aliasTie ? { aliasTie: cfg.aliasTie } : {}), ...(cfg.policyConflict ? { policyConflict: cfg.policyConflict } : {}) });
    this.strat = cfg.strategy({
      self: id,
      deliver: (doc) => this.applier.apply(doc, this.now()),
      isKnown: (u) => this.applier.isKnown(u),
      now: () => this.now(),
      skew: cfg.skew ?? 30,
      quotas: { ...DEFAULT_QUOTAS, ...cfg.quotas },
      replaceNewer: cfg.replaceNewer ?? false,
      maxDocsPerSync: cfg.maxDocsPerSync ?? 32,
    });
  }

  now(): number {
    return this.clock.t + this.offset;
  }

  rev(): string {
    return `${this.strat.version()}:${this.applier.version()}`;
  }

  /** After anything reached the applier: policies waiting for their base may now apply. */
  resolvePending(): void {
    if (!this.applier.hasPending()) {
      return;
    }
    for (const r of this.applier.retryPending(this.now())) this.strat.ack(r.doc, r.outcome);
  }
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

export function simulate(cfg: SimConfig, conn: ConnEvent[], msgs: MsgEvent[]): SimResult {
  const clock = { t: 0 };
  const skew = cfg.skew ?? 30;
  const period = cfg.periodSeconds ?? 3600;
  const trustedBy = (id: string): string[] => (cfg.initialTrust ?? []).flatMap(([x, y]) => (x === id ? [y] : y === id ? [x] : []));
  const nodes = new Map<string, SimNode>();
  for (const m of cfg.machines) nodes.set(m, new SimNode(m, cfg.clockOffsets?.[m] ?? 0, clock, cfg, trustedBy(m)));
  const node = (id: string): SimNode => {
    const n = nodes.get(id);
    if (n === undefined) {
      throw new Error(`timeline names machine ${id}, which is not in the configuration (${cfg.machines.length} machines)`);
    }
    return n;
  };
  const links = new Set<string>();
  for (const [a, b] of cfg.initial?.links ?? []) links.add(pairKey(a, b));
  for (const id of cfg.initial?.awake ?? []) node(id).awake = true;

  const metrics: Metrics = {
    syncs: 0,
    refusedLinks: 0,
    frames: 0,
    bytes: { summary: 0, offer: 0, docs: 0, acks: 0, total: 0 },
    docsSent: 0,
    acksSent: 0,
    duplicates: 0,
    maxHeldDocs: 0,
    maxStoredBytes: 0,
    avgStoredBytes: 0,
    avgHeldDocs: 0,
    lastChangeAt: 0,
    lastIssueAt: 0,
    idleSync: { frames: 0, bytes: 0, docs: 0 },
    syncLog: [],
  };
  const issued: SimDoc[] = [];

  // ---- trust ----
  const accepts = (x: SimNode, y: SimNode): boolean => {
    if (cfg.trust === 'none') {
      return true;
    }
    if (cfg.trust === 'pinned') {
      return x.applier.trusts(y.id);
    }
    const since = cfg.registeredAt?.[y.id] ?? 0;
    return since <= clock.t && (x.applier.state().revoked[y.id] ?? 0) < 1;
  };

  // ---- one synchronisation ----
  const receive = (to: SimNode, item: SimDoc | Ack): void => {
    const wasHandled = !('sig' in item) && to.applier.handled.has(item.id);
    const res = to.strat.accept(item);
    if (!('sig' in item) && (res.status === 'dup' || res.status === 'known' || (res.status === 'delivered' && wasHandled))) {
      metrics.duplicates++;
    }
    to.resolvePending();
  };

  const outgoing = (from: SimNode, theirs: Summary): Outgoing => {
    const h = cfg.hostile?.[from.id];
    if (h?.drop) {
      return { docs: [], acks: [] };
    }
    const base = from.strat.diff(theirs);
    if (!h || (!h.forgeAcks && !h.replay)) {
      return base;
    }
    const seen = from.strat.everSeen();
    const forged: Ack[] = h.forgeAcks ? seen.map((d) => ({ id: d.id, to: d.to, outcome: 'installed' as Outcome, exp: d.expiresAt, sig: 'forged' })) : [];
    return { docs: h.replay ? seen : base.docs, acks: [...base.acks, ...forged], ...(base.truncated ? { truncated: true } : {}) };
  };

  const truncated = new Set<string>();

  const sync = (a: SimNode, b: SimNode, idle = false): SyncRecord => {
    for (const n of [a, b]) n.strat.gc(n.now());
    // The existing revocation catch-up of distribution.md (grow-only union): not under test, not counted.
    const ea = a.applier.revocationEntries();
    const eb = b.applier.revocationEntries();
    a.applier.mergeRevocations(eb);
    b.applier.mergeRevocations(ea);
    const rec: SyncRecord = { t: clock.t, a: a.id, b: b.id, frames: 0, bytes: { summary: 0, offer: 0, docs: 0, acks: 0 }, docs: 0, acks: 0 };
    const sa = a.strat.summary();
    const sb = b.strat.summary();
    rec.frames += 2;
    rec.bytes.summary += jsonBytes(sa) + jsonBytes(sb);
    let ta = sb;
    let tb = sa;
    if (sa.digest !== undefined && sb.digest !== undefined) {
      const lying = [a.id, b.id].some((id) => cfg.hostile?.[id]?.forgeAcks === true || cfg.hostile?.[id]?.replay === true);
      // A hostile peer announces whatever digest it likes: it can always force the full exchange.
      if (sa.digest === sb.digest && !lying) {
        return finish(rec, idle);
      }
      if (a.strat.refine && b.strat.refine) {
        const ra = a.strat.refine(sa, sb);
        const rb = b.strat.refine(sb, sa);
        rec.frames += 2;
        rec.bytes.summary += jsonBytes(ra) + jsonBytes(rb);
        ta = rb;
        tb = ra;
      }
    }
    const outA = outgoing(a, ta);
    const outB = outgoing(b, tb);
    if (outA.truncated || outB.truncated) {
      truncated.add(pairKey(a.id, b.id));
    } else {
      truncated.delete(pairKey(a.id, b.id));
    }
    const push = (from: SimNode, to: SimNode, out: Outgoing): void => {
      let docs = out.docs;
      let acks = out.acks;
      if (from.strat.twoPhase && docs.length + acks.length > 0) {
        // Offer / want: the sender lists the ids it would send (documents and acks), the receiver answers with the ones it lacks.
        rec.frames += 2;
        rec.bytes.offer += jsonBytes([...docs.map((d) => d.id), ...acks.map(ackNodeId)]);
        docs = docs.filter((d) => !to.strat.knows(d.id));
        acks = acks.filter((x) => !to.strat.knows(ackNodeId(x)));
        rec.bytes.offer += jsonBytes([...docs.map((d) => d.id), ...acks.map(ackNodeId)]);
        if (docs.length > (cfg.maxDocsPerSync ?? 32)) {
          truncated.add(pairKey(a.id, b.id));
          docs = docs.slice(0, cfg.maxDocsPerSync ?? 32);
        }
      }
      if (acks.length > 0) {
        rec.frames += 1;
        rec.acks += acks.length;
        for (const ack of acks) {
          rec.bytes.acks += jsonBytes(ack);
          receive(to, ack);
        }
      }
      if (docs.length > 0) {
        rec.frames += 1;
        rec.docs += docs.length;
        for (const d of docs) {
          rec.bytes.docs += docBytes(d);
          receive(to, d);
        }
      }
    };
    const ownA = a.strat.ownAcks().length;
    const ownB = b.strat.ownAcks().length;
    push(a, b, outA);
    push(b, a, outB);
    // The session is still open: a machine that just signed acks tells the peer at once.
    const back = (x: SimNode, from: number, y: SimNode): void => {
      const fresh = x.strat.ownAcks().slice(from);
      if (fresh.length === 0) {
        return;
      }
      rec.frames += 1;
      rec.acks += fresh.length;
      for (const ack of fresh) {
        rec.bytes.acks += jsonBytes(ack);
        receive(y, ack);
      }
    };
    back(a, ownA, b);
    back(b, ownB, a);
    return finish(rec, idle);
  };

  const finish = (rec: SyncRecord, idle: boolean): SyncRecord => {
    const total = rec.bytes.summary + rec.bytes.offer + rec.bytes.docs + rec.bytes.acks;
    if (idle) {
      metrics.idleSync = { frames: rec.frames, bytes: total, docs: rec.docs };
      return rec;
    }
    metrics.syncs++;
    metrics.frames += rec.frames;
    metrics.bytes.summary += rec.bytes.summary;
    metrics.bytes.offer += rec.bytes.offer;
    metrics.bytes.docs += rec.bytes.docs;
    metrics.bytes.acks += rec.bytes.acks;
    metrics.bytes.total += total;
    metrics.docsSent += rec.docs;
    metrics.acksSent += rec.acks;
    metrics.syncLog.push(rec);
    return rec;
  };

  // ---- settle: synchronise every linked, awake, trusting pair whose state moved since their last synchronisation ----
  const marks = new Map<string, string>();
  const eligiblePairs = (): [SimNode, SimNode][] => {
    const out: [SimNode, SimNode][] = [];
    for (const key of [...links].sort()) {
      const [x, y] = key.split('|') as [string, string];
      const a = node(x);
      const b = node(y);
      if (a.awake && b.awake) {
        out.push([a, b]);
      }
    }
    return out;
  };
  const settle = (): void => {
    for (let guard = 0; ; guard++) {
      if (guard > 20_000) {
        throw new Error('simulator: synchronisation does not settle after 20000 rounds; a strategy keeps changing state without converging');
      }
      let did = false;
      for (const [a, b] of eligiblePairs()) {
        const key = pairKey(a.id, b.id);
        const mark = `${a.rev()}/${b.rev()}`;
        if (marks.get(key) === mark && !truncated.has(key)) {
          continue;
        }
        if (!accepts(a, b) || !accepts(b, a)) {
          if (marks.get(key) !== mark) {
            metrics.refusedLinks++;
          }
          marks.set(key, mark);
          continue;
        }
        sync(a, b);
        marks.set(key, `${a.rev()}/${b.rev()}`);
        did = true;
      }
      if (!did) {
        return;
      }
    }
  };

  // ---- storage sampling ----
  let lastSampleT: number | undefined;
  let lastHeld = 0;
  let lastStored = 0;
  let integralStored = 0;
  let integralHeld = 0;
  let lastRevSum = '';
  const sample = (): void => {
    let held = 0;
    let stored = 0;
    let revSum = '';
    for (const n of nodes.values()) {
      held += n.strat.held().length;
      const bytes = n.strat.heldBytes() + n.strat.knowledgeBytes();
      stored += bytes;
      metrics.maxHeldDocs = Math.max(metrics.maxHeldDocs, n.strat.held().length);
      metrics.maxStoredBytes = Math.max(metrics.maxStoredBytes, bytes);
      revSum += n.rev() + ',';
    }
    if (lastSampleT !== undefined) {
      integralStored += lastStored * (clock.t - lastSampleT);
      integralHeld += lastHeld * (clock.t - lastSampleT);
    }
    lastSampleT = clock.t;
    lastStored = stored;
    lastHeld = held;
    if (revSum !== lastRevSum) {
      metrics.lastChangeAt = clock.t;
      lastRevSum = revSum;
    }
  };

  // ---- the check of "never dropped before expiry or ack" ----
  const guardDrops = (): void => {
    for (const n of nodes.values()) {
      const before = new Set(guardHeld.get(n.id) ?? []);
      const nowHeld = new Set(n.strat.held().map((d) => d.id));
      for (const id of before) {
        if (nowHeld.has(id)) {
          continue;
        }
        const doc = guardDocs.get(id);
        const mayDrop = n.strat.acked(id) || (doc !== undefined && n.now() - skew > doc.expiresAt) || n.strat.counters.evicted > 0 || n.strat.counters.replacedNewer > 0 || n.applier.handled.has(id);
        if (!mayDrop) {
          n.strat.counters.droppedUnacked++;
        }
      }
      guardHeld.set(n.id, [...nowHeld]);
      for (const d of n.strat.held()) guardDocs.set(d.id, d);
    }
  };
  const guardHeld = new Map<string, string[]>();
  const guardDocs = new Map<string, SimDoc>();

  // ---- events ----
  interface Ev {
    t: number;
    seq: number;
    run: () => void;
  }
  const evs: Ev[] = [];
  let seq = 0;
  for (const e of conn) {
    evs.push({
      t: e.t,
      seq: seq++,
      run: () => {
        if (e.type === 'wake') {
          const n = node(e.node);
          n.awake = true;
          n.strat.gc(n.now());
          while (n.inbox.length > 0) deliverDirect(n, n.inbox.shift()!);
        } else if (e.type === 'sleep') {
          node(e.node).awake = false;
        } else if (e.type === 'link') {
          links.add(pairKey(e.a, e.b));
        } else if (e.type === 'unlink') {
          links.delete(pairKey(e.a, e.b));
        }
      },
    });
  }
  const deliverDirect = (n: SimNode, doc: SimDoc): void => {
    const wasHandled = n.applier.handled.has(doc.id);
    const out = n.applier.apply(doc, n.now());
    if (wasHandled) {
      metrics.duplicates++;
    }
    if (out !== 'pending' && out !== 'expired') {
      n.strat.ack(doc, out);
    }
    n.resolvePending();
  };
  for (const m of msgs) {
    const holder: { doc?: SimDoc } = {};
    evs.push({
      t: m.t,
      seq: seq++,
      run: () => {
        const by = node(m.by);
        if (!by.awake) {
          throw new Error(`timeline error: ${m.by} signs a ${m.kind} document at t=${m.t} while it is asleep; wake it first`);
        }
        const doc = makeDoc({ kind: m.kind, to: m.to, issuedAt: m.t + by.offset, inner: m.inner, salt: `${m.by}${m.salt ?? ''}`, ...(m.ttl !== undefined ? { ttl: m.ttl } : {}), ...(m.size !== undefined ? { size: m.size } : {}) });
        const stamped = by.strat.stamp(doc);
        by.resolvePending();
        holder.doc = stamped;
        issued.push(stamped);
        metrics.lastIssueAt = m.t;
      },
    });
    for (const arr of m.arrivals ?? []) {
      evs.push({
        t: arr.t,
        seq: seq++,
        run: () => {
          const n = node(arr.at);
          if (holder.doc === undefined) {
            throw new Error(`timeline error: an arrival at t=${arr.t} precedes the issue of its document (t=${m.t})`);
          }
          if (n.awake) {
            deliverDirect(n, holder.doc);
          } else {
            n.inbox.push(holder.doc);
          }
        },
      });
    }
  }
  evs.sort((x, y) => x.t - y.t || x.seq - y.seq);

  const step = (t: number, run?: () => void): void => {
    clock.t = t;
    run?.();
    for (const n of nodes.values()) if (n.awake) {
      n.strat.gc(n.now());
    }
    guardDrops();
    settle();
    guardDrops();
    sample();
  };

  const firstT = evs[0]?.t ?? 0;
  const lastEvT = evs[evs.length - 1]?.t ?? 0;
  const horizon = Math.max(cfg.horizon ?? lastEvT, lastEvT);
  step(firstT);
  let nextTick = firstT + period;
  for (const e of evs) {
    while (nextTick < e.t) {
      step(nextTick);
      nextTick += period;
    }
    step(e.t, e.run);
  }
  while (nextTick <= horizon) {
    step(nextTick);
    nextTick += period;
  }
  if (horizon > clock.t) {
    step(horizon);
  }

  // One more synchronisation on an already synchronised pair: what an idle periodic re-sync costs.
  for (const [a, b] of eligiblePairs()) {
    if (accepts(a, b) && accepts(b, a)) {
      sync(a, b, true);
      break;
    }
  }

  const finals: Record<string, NodeFinal> = {};
  for (const n of nodes.values()) {
    finals[n.id] = {
      awake: n.awake,
      installed: n.applier.state(),
      handled: Object.fromEntries([...n.applier.handled].sort(([x], [y]) => (x < y ? -1 : 1))),
      held: n.strat
        .held()
        .map((d) => d.id)
        .sort(),
      heldBytes: n.strat.heldBytes(),
      knowledgeBytes: n.strat.knowledgeBytes(),
      fingerprint: n.strat.fingerprint(),
      conflicts: n.applier.conflicts,
      counters: n.strat.counters,
      pending: n.applier.hasPending(),
      pendingIds: n.applier.pendingIds(),
      installs: n.applier.installs(),
    };
  }
  const span = Math.max(1, clock.t - firstT);
  metrics.avgStoredBytes = integralStored / span / nodes.size;
  metrics.avgHeldDocs = integralHeld / span / nodes.size;
  return { nodes: finals, metrics, issued };
}
