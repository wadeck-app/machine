import { DOCUMENT_SKEW_SECONDS } from '../document.js';
import type { ApplyOutcome, Outcome, SimDoc } from './types.js';

// The addressee side of the model: the ONLY place that decides what a machine has received (peer-fallback.md, "Model"). Pure state machine, the
// rules of the real appliers (documentApply.ts, policy.ts, aliases.ts, revocation.ts) restated over the fields of `Inner`.

export interface ApplierOptions {
  self: string;
  skew?: number;
  /**
   * Equal serial, different content (two partitions each took "previous + 1"). `first`: today's `compareAliases` ('same': acknowledged, not installed), so the
   * arrival order decides. `rank`: the higher (serial, id) wins whatever the order. A change of rule, not of format.
   */
  aliasTie?: 'first' | 'rank';
  /**
   * Two policies with the same version and base (two partitions edited the same target). `first`: compare-and-set, the first to arrive wins, the other is
   * refused. `rank-replace`: the higher id replaces an equal version; contradicts the literal text of hard rule 4 (base must equal the current version).
   */
  policyConflict?: 'first' | 'rank-replace';
  /** Machines trusted from the start (registrations installed before the timeline). */
  trusted?: string[];
}

export interface Conflict {
  kind: string;
  /** serial (aliases, notice-recipients, self-registration) or base version (policy) the documents share. */
  key: string;
  /** Every distinct document seen for that key, sorted. Reported whatever the arrival order and whatever is installed. */
  ids: string[];
  /** What the applier does about it. */
  rule: string;
}

export interface InstalledState {
  peers: Record<string, number>;
  revoked: Record<string, number>;
  policy: { version: number; highestSeen: number; id: string } | null;
  aliases: { serial: number; id: string } | null;
  noticeRecipients: { serial: number; id: string } | null;
  selfRegistration: { serial: number; id: string } | null;
}

type Single = 'aliases' | 'notice-recipients' | 'self-registration';
interface Held {
  serial: number;
  id: string;
}

const sortedRecord = (r: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)));

export class Applier {
  /** What `inbox-state.json` remembers: a final outcome per document id. */
  readonly handled = new Map<string, Outcome>();
  readonly conflicts: Conflict[] = [];
  private readonly self: string;
  private readonly skew: number;
  private readonly aliasTie: 'first' | 'rank';
  private readonly policyConflict: 'first' | 'rank-replace';
  private readonly peers: Record<string, number> = {};
  private readonly revoked: Record<string, number> = {};
  private policy: { version: number; highestSeen: number; id: string; base: number } | null = null;
  private readonly singles: Partial<Record<Single, Held>> = {};
  private readonly pending = new Map<string, SimDoc>();
  private readonly groups = new Map<string, { ids: Set<string>; conflict?: Conflict }>();
  private readonly installCount = new Map<string, number>();
  private revision = 0;

  constructor(o: ApplierOptions) {
    this.self = o.self;
    this.skew = o.skew ?? DOCUMENT_SKEW_SECONDS;
    this.aliasTie = o.aliasTie ?? 'first';
    this.policyConflict = o.policyConflict ?? 'first';
    for (const u of o.trusted ?? []) this.peers[u] = 1;
  }

  trusts(uuid: string): boolean {
    return this.peers[uuid] !== undefined;
  }

  /** The addressee knows this machine: carriers evict documents for unknown addressees first. */
  isKnown(uuid: string): boolean {
    return uuid === this.self || this.trusts(uuid);
  }

  /** The revocation entries this machine knows (what the peer catch-up of distribution.md exchanges). */
  revocationEntries(): { uuid: string; serial: number }[] {
    return Object.entries(this.revoked).map(([uuid, serial]) => ({ uuid, serial }));
  }

  hasPending(): boolean {
    return this.pending.size > 0;
  }

  pendingIds(): string[] {
    return [...this.pending.keys()].sort();
  }

  /** How many times each document was installed (must be 1 for every installed document). */
  installs(): Record<string, number> {
    return Object.fromEntries([...this.installCount].sort(([a], [b]) => (a < b ? -1 : 1)));
  }

  /** Bumped when installed state, handled or pending changed: lets the simulator re-synchronise only pairs that can have something new. */
  version(): number {
    return this.revision;
  }

  /** Grow-only merge, whatever the date of the list. Returns true when something new was learned. */
  mergeRevocations(entries: { uuid: string; serial: number }[]): boolean {
    const changed = this.mergeInner(entries);
    if (changed) {
      this.revision++;
    }
    return changed;
  }

  private mergeInner(entries: { uuid: string; serial: number }[]): boolean {
    let changed = false;
    for (const e of entries) {
      if ((this.revoked[e.uuid] ?? 0) < e.serial) {
        this.revoked[e.uuid] = e.serial;
        changed = true;
      }
      const have = this.peers[e.uuid];
      if (have !== undefined && have <= e.serial) {
        delete this.peers[e.uuid];
        changed = true;
      }
    }
    return changed;
  }

  state(): InstalledState {
    const single = (k: Single): Held | null => this.singles[k] ?? null;
    return {
      peers: sortedRecord(this.peers),
      revoked: sortedRecord(this.revoked),
      policy: this.policy === null ? null : { version: this.policy.version, highestSeen: this.policy.highestSeen, id: this.policy.id },
      aliases: single('aliases'),
      noticeRecipients: single('notice-recipients'),
      selfRegistration: single('self-registration'),
    };
  }

  private snapshot(): string {
    return `${JSON.stringify(this.state())}|${this.handled.size}|${this.pending.size}|${this.conflicts.length}|${this.conflicts.map((c) => c.ids.length).join(',')}`;
  }

  apply(doc: SimDoc, now: number): ApplyOutcome {
    const before = this.snapshot();
    const outcome = this.applyInner(doc, now);
    if (this.snapshot() !== before) {
      this.revision++;
    }
    return outcome;
  }

  private applyInner(doc: SimDoc, now: number): ApplyOutcome {
    if (doc.to !== this.self) {
      throw new Error(`applier of ${this.self}: document ${doc.id} is addressed to ${doc.to}: only the addressee decides, route it to its owner`);
    }
    if (this.handled.has(doc.id)) {
      return 'already-installed';
    }
    if (this.pending.has(doc.id)) {
      return 'pending';
    }
    if (now - this.skew > doc.expiresAt) {
      return 'expired';
    }
    this.noteConflict(doc);
    const outcome = this.decide(doc);
    if (outcome === 'pending') {
      this.pending.set(doc.id, doc);
      return 'pending';
    }
    this.record(doc, outcome);
    return outcome;
  }

  private record(doc: SimDoc, outcome: Outcome): void {
    this.handled.set(doc.id, outcome);
    if (outcome === 'installed') {
      this.installCount.set(doc.id, (this.installCount.get(doc.id) ?? 0) + 1);
    }
  }

  /** Re-examines the pending policies after an install: those whose base is now installed apply, in (version, id) order. */
  retryPending(now: number): { doc: SimDoc; outcome: Outcome }[] {
    const before = this.snapshot();
    const resolved = this.retryInner(now);
    if (this.snapshot() !== before) {
      this.revision++;
    }
    return resolved;
  }

  private retryInner(now: number): { doc: SimDoc; outcome: Outcome }[] {
    const resolved: { doc: SimDoc; outcome: Outcome }[] = [];
    for (;;) {
      const candidates = [...this.pending.values()].sort((a, b) => (a.inner.version ?? 0) - (b.inner.version ?? 0) || (a.id < b.id ? -1 : 1));
      let progress = false;
      for (const doc of candidates) {
        if (now - this.skew > doc.expiresAt) {
          this.pending.delete(doc.id);
          continue;
        }
        const outcome = this.decide(doc);
        if (outcome === 'pending') {
          continue;
        }
        this.pending.delete(doc.id);
        this.record(doc, outcome);
        resolved.push({ doc, outcome });
        progress = true;
        break;
      }
      if (!progress) {
        return resolved;
      }
    }
  }

  /**
   * Concurrent documents are detected by what they share, not by what is installed: aliases-like documents with the same serial, policies edited from
   * the same base. Reported once, with every id seen, whatever the order of arrival.
   */
  private noteConflict(doc: SimDoc): void {
    let kind: string;
    let key: string;
    if (doc.kind === 'policy') {
      kind = 'policy';
      key = String(doc.inner.baseVersion);
    } else if (doc.kind === 'aliases' || doc.kind === 'notice-recipients' || doc.kind === 'self-registration') {
      kind = doc.kind;
      key = String(doc.inner.serial);
    } else {
      return;
    }
    const groupKey = `${kind}:${key}`;
    const g = this.groups.get(groupKey) ?? { ids: new Set<string>() };
    g.ids.add(doc.id);
    this.groups.set(groupKey, g);
    if (g.ids.size < 2) {
      return;
    }
    const rule =
      kind === 'policy'
        ? this.policyConflict === 'rank-replace'
          ? 'same base: highest id replaces'
          : 'same base: compare-and-set, first arrival kept'
        : this.aliasTie === 'rank'
          ? 'equal serial: highest id wins'
          : 'equal serial: first arrival kept';
    if (g.conflict === undefined) {
      g.conflict = { kind, key, ids: [], rule };
      this.conflicts.push(g.conflict);
    }
    g.conflict.ids = [...g.ids].sort();
  }

  private decide(doc: SimDoc): Outcome | 'pending' {
    switch (doc.kind) {
      case 'peer':
        return this.decidePeer(doc);
      case 'revocation':
        return this.mergeInner(doc.inner.entries ?? []) ? 'installed' : 'already-installed';
      case 'policy':
        return this.decidePolicy(doc);
      case 'policy-op':
        // Same: an op is retained until a whole policy reads it, not replaced by serial or version (timelines never generate one).
        throw new Error(`document ${doc.id} is a policy-op: the replication simulation does not model it (timelines never generate one)`);
      case 'admin-key-copy':
        // Not part of the replication study (a one-shot document for one addressee, kept pending until a human accepts it): loud, never a silent guess.
        throw new Error(`document ${doc.id} is an admin-key-copy: the replication simulation does not model it (timelines never generate one)`);
      case 'message-rights':
        // Not part of the replication study (a replace-newer manifest signed for the whole network, not modelled here): loud, never a silent guess.
        throw new Error(`document ${doc.id} is a message-rights manifest: the replication simulation does not model it (timelines never generate one)`);
      default:
        return this.decideSingle(doc, doc.kind);
    }
  }

  private decidePeer(doc: SimDoc): Outcome {
    const subject = doc.inner.subject;
    const serial = doc.inner.serial;
    if (subject === undefined || serial === undefined) {
      throw new Error(`peer document ${doc.id} has no subject or serial: malformed simulation input`);
    }
    if (subject === this.self) {
      return 'rejected';
    }
    if ((this.revoked[subject] ?? 0) >= serial) {
      return 'rejected';
    }
    const have = this.peers[subject];
    if (have === undefined || serial > have) {
      this.peers[subject] = serial;
      return 'installed';
    }
    return serial === have ? 'already-installed' : 'superseded';
  }

  private decideSingle(doc: SimDoc, kind: Single): Outcome {
    const serial = doc.inner.serial;
    if (serial === undefined) {
      throw new Error(`${kind} document ${doc.id} has no serial: malformed simulation input`);
    }
    const cur = this.singles[kind];
    if (cur === undefined || serial > cur.serial) {
      this.singles[kind] = { serial, id: doc.id };
      return 'installed';
    }
    if (serial < cur.serial) {
      return 'superseded';
    }
    if (cur.id === doc.id) {
      return 'already-installed';
    }
    if (this.aliasTie === 'rank' && doc.id > cur.id) {
      this.singles[kind] = { serial, id: doc.id };
      return 'installed';
    }
    return 'superseded';
  }

  private decidePolicy(doc: SimDoc): Outcome | 'pending' {
    const { version, baseVersion } = doc.inner;
    if (version === undefined || baseVersion === undefined) {
      throw new Error(`policy document ${doc.id} has no version or baseVersion: malformed simulation input`);
    }
    const cur = this.policy;
    const currentVersion = cur?.version ?? 0;
    const highest = cur?.highestSeen ?? 0;
    if (version <= highest) {
      if (this.policyConflict === 'rank-replace' && cur !== null && cur.version === version && cur.base === baseVersion && doc.id > cur.id) {
        this.policy = { ...cur, id: doc.id };
        return 'installed';
      }
      return 'superseded';
    }
    if (baseVersion === currentVersion) {
      this.policy = { version, highestSeen: version, id: doc.id, base: baseVersion };
      return 'installed';
    }
    if (baseVersion > currentVersion) {
      return 'pending';
    }
    // Edited from an older version than the installed one: compare-and-set refuses it (stale-base).
    return 'superseded';
  }
}
