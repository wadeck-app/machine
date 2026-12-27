// When does a machine contact its peers to hand documents over or collect its own? (carriers.md WP-10, 2026-12-24_carriers-contact-triggers.md.)
// USER DECISION: no periodic contact job and no announce. A round (one sequential dial per trusted peer) starts only on an event:
//   start           the daemon came up
//   wake            the clock jumped (the machine slept with the daemon alive), seen as a gap between two local checks
//   network         the set of network interfaces changed
//   enrolled        this machine got its admin key after the daemon started
//   stored          a holder stored a document for X: it tries X once at once
//   retry           one-shot timer per (peer, document), armed ONLY by a typed deferred refusal
// The only recurring thing is a LOCAL check every 30 s (clock gap and interface signature): it dials nothing by itself.
// A carrier never wakes a machine (D-C18): this file has no such dependency. Pure: the clock, the timers and the dial are injected.

export type CarryTrigger = 'start' | 'wake' | 'network' | 'enrolled' | 'stored' | 'retry';

/** What a dial reports back (the round client, carrySync.ts, builds it). */
export interface CarryDialOutcome {
  /** The peer answered and spoke the protocol: it counts as "reachable last time". */
  reached: boolean;
  /** Documents the peer answered with a typed temporary reason: one retry timer each. */
  deferred?: Array<{ id: string; retryAfterMs: number }>;
  /** Documents the peer acknowledged (signed): their retry timer is cancelled. */
  acked?: string[];
}

export interface CarryScheduleDeps {
  /** Milliseconds, on the wall clock (a sleep shows as a jump). */
  now: () => number;
  timer: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
  /** The trusted peers this machine knows now (not itself). */
  peers: () => Array<{ uuid: string }>;
  /** Checked right before every dial: a peer revoked or removed since is never dialed. */
  isDialable: (uuid: string) => boolean;
  dial: (uuid: string, reason: CarryTrigger) => Promise<CarryDialOutcome>;
  /** A string that changes when the network interfaces change. Absent: no network trigger. */
  networkSignature?: () => string;
  /** Run at every local check (30 s): the daemon retries what is cheap to retry (an enrolment that appeared). Must not throw. */
  onCheck?: () => void;
  /** True when a known peer answered the last time (decides the start barrier). */
  knownPeerReachedBefore: () => boolean;
  /** Called after a dial that reached the peer (persisted by the daemon for the next start). */
  onReached?: (uuid: string, at: number) => void;
  /** When this machine last reached a peer, ms; the round dials the most recent first. */
  lastReached?: (uuid: string) => number | undefined;
  log: (line: string) => void;
}

/** The local check: clock gap and interface signature. Not a contact timer. */
export const CHECK_MS = 30_000;
/** A gap this large between two checks means the machine slept (3 missed checks). */
export const WAKE_GAP_MS = 90_000;
/** A peer is dialed at most once per this long by the rounds of start, wake, network and enrolled. */
export const PEER_MIN_INTERVAL_MS = 5 * 60_000;
/** A stored document dials its addressee at once, except when it was dialed this recently (flood guard, D-C34). */
export const DOCUMENT_STORED_MIN_MS = 30_000;
/** Q3: runs wait at most this long for the first round at start. */
export const BARRIER_MS = 5000;

export class CarryScheduler {
  private readonly lastDial = new Map<string, { at: number; reached: boolean }>();
  private readonly retries = new Map<string, { peer: string; id: string; at: number; handle: unknown }>();
  private checkHandle: unknown;
  private barrierHandle: unknown;
  private lastCheck = 0;
  private signature: string | undefined;
  private stopped = false;
  /** Everything that dials goes through this one queue: never two dials at once. */
  private tail: Promise<void> = Promise.resolve();
  private busy = 0;
  private roundActive = false;
  private pending: CarryTrigger | undefined;
  private gate: Promise<void> = Promise.resolve();
  private openGate: () => void = () => undefined;

  constructor(private readonly deps: CarryScheduleDeps) {}

  /** Starts the local check, the first round and, when a known peer answered last time, the barrier. */
  start(): void {
    this.lastCheck = this.deps.now();
    this.signature = this.deps.networkSignature?.();
    this.armCheck();
    let reachedBefore = false;
    try {
      reachedBefore = this.deps.knownPeerReachedBefore() && this.deps.peers().length > 0;
    } catch (e) {
      this.deps.log(`[warn] carry: cannot tell whether a peer was reachable last time (${(e as Error).message}): runs are not delayed at start`);
    }
    if (reachedBefore) {
      this.gate = new Promise<void>((resolve) => (this.openGate = resolve));
      this.barrierHandle = this.deps.timer.set(() => this.release(), BARRIER_MS);
    }
    this.trigger('start');
  }

  /** Resolves when runs may be served (Q3): open at once, or after the first round, or after 5 s. */
  barrier(): Promise<void> {
    return this.gate;
  }

  private release(): void {
    if (this.barrierHandle !== undefined) {
      this.deps.timer.clear(this.barrierHandle);
      this.barrierHandle = undefined;
    }
    this.openGate();
  }

  stop(): void {
    this.stopped = true;
    if (this.checkHandle !== undefined) {
      this.deps.timer.clear(this.checkHandle);
    }
    this.checkHandle = undefined;
    for (const r of this.retries.values()) this.deps.timer.clear(r.handle);
    this.retries.clear();
    this.release();
  }

  /** Resolves when nothing is queued or running (tests and the daemon stop). */
  async idle(): Promise<void> {
    while (this.busy > 0) await this.tail;
  }

  private enqueue(task: () => Promise<void>): void {
    this.busy += 1;
    this.tail = this.tail
      .then(task)
      .catch((e: unknown) => this.deps.log(`[warn] carry: ${(e as Error).message}`))
      .finally(() => {
        this.busy -= 1;
      });
  }

  /** A round of every trusted peer for `reason`. Rounds never overlap: one that arrives meanwhile is merged into one more round. */
  trigger(reason: CarryTrigger): void {
    if (this.stopped) {
      return;
    }
    if (this.roundActive) {
      this.pending = reason;
      return;
    }
    this.roundActive = true;
    this.enqueue(async () => {
      try {
        await this.round(reason);
      } finally {
        this.roundActive = false;
        this.release();
        const next = this.pending;
        this.pending = undefined;
        if (next !== undefined) {
          this.trigger(next);
        }
      }
    });
  }

  /** A holder stored a document for `to`: that machine is tried once now. */
  documentStored(to: string): void {
    if (this.stopped) {
      return;
    }
    this.enqueue(async () => {
      const last = this.lastDial.get(to);
      if (last !== undefined && this.deps.now() - last.at < DOCUMENT_STORED_MIN_MS) {
        return;
      }
      await this.dialOne(to, 'stored');
    });
  }

  /** One retry per (peer, document): a second call replaces the timer. Used only for typed deferred refusals. */
  armRetry(peer: string, id: string, delayMs: number): void {
    if (this.stopped) {
      return;
    }
    const key = `${peer}\u0000${id}`;
    const old = this.retries.get(key);
    if (old) {
      this.deps.timer.clear(old.handle);
    }
    const at = this.deps.now() + delayMs;
    const handle = this.deps.timer.set(() => {
      this.retries.delete(key);
      // The other documents of this peer whose timers fall together are served by this very dial.
      for (const [k, r] of [...this.retries]) {
        if (r.peer === peer && r.at <= at + 1000) {
          this.deps.timer.clear(r.handle);
          this.retries.delete(k);
        }
      }
      this.enqueue(() => this.dialOne(peer, 'retry'));
    }, delayMs);
    this.retries.set(key, { peer, id, at, handle });
  }

  cancelRetry(peer: string, id: string): void {
    const key = `${peer}\u0000${id}`;
    const r = this.retries.get(key);
    if (!r) {
      return;
    }
    this.deps.timer.clear(r.handle);
    this.retries.delete(key);
  }

  private armCheck(): void {
    this.checkHandle = this.deps.timer.set(() => {
      this.checkHandle = undefined;
      if (this.stopped) {
        return;
      }
      this.check();
      this.armCheck();
    }, CHECK_MS);
  }

  private check(): void {
    const now = this.deps.now();
    const gap = now - this.lastCheck;
    this.lastCheck = now;
    try {
      this.deps.onCheck?.();
    } catch (e) {
      this.deps.log(`[warn] carry: local check failed (${(e as Error).message})`);
    }
    let reason: CarryTrigger | undefined;
    if (gap > WAKE_GAP_MS) {
      reason = 'wake';
    }
    if (this.deps.networkSignature !== undefined) {
      let next: string | undefined;
      try {
        next = this.deps.networkSignature();
      } catch (e) {
        this.deps.log(`[warn] carry: cannot read the network interfaces (${(e as Error).message}): a change of network is not noticed`);
      }
      if (next !== undefined && next !== this.signature) {
        this.signature = next;
        reason ??= 'network';
      }
    }
    if (reason !== undefined) {
      this.trigger(reason);
    }
  }

  private async round(reason: CarryTrigger): Promise<void> {
    const peers = this.deps.peers().map((p) => p.uuid);
    peers.sort((a, b) => (this.deps.lastReached?.(b) ?? 0) - (this.deps.lastReached?.(a) ?? 0) || (a < b ? -1 : 1));
    for (const uuid of peers) {
      if (this.stopped) {
        return;
      }
      const last = this.lastDial.get(uuid);
      // A peer that answered is not asked again within 5 minutes; one that did not answer may be tried again after 30 s (a link that appeared).
      if (last !== undefined && this.deps.now() - last.at < (last.reached ? PEER_MIN_INTERVAL_MS : DOCUMENT_STORED_MIN_MS)) {
        continue;
      }
      await this.dialOne(uuid, reason);
    }
  }

  private async dialOne(uuid: string, reason: CarryTrigger): Promise<void> {
    if (this.stopped) {
      return;
    }
    let dialable = false;
    try {
      dialable = this.deps.isDialable(uuid);
    } catch (e) {
      this.deps.log(`[warn] carry: cannot tell whether ${uuid} is trusted (${(e as Error).message}): it is not dialed`);
    }
    if (!dialable) {
      return;
    }
    this.lastDial.set(uuid, { at: this.deps.now(), reached: false });
    let outcome: CarryDialOutcome;
    try {
      outcome = await this.deps.dial(uuid, reason);
    } catch (e) {
      this.deps.log(`[warn] carry: the contact with ${uuid} failed unexpectedly (${(e as Error).message})`);
      return;
    }
    if (outcome.reached) {
      this.lastDial.set(uuid, { at: this.deps.now(), reached: true });
      try {
        this.deps.onReached?.(uuid, this.deps.now());
      } catch (e) {
        this.deps.log(`[warn] carry: cannot remember that ${uuid} was reachable (${(e as Error).message})`);
      }
    }
    for (const id of outcome.acked ?? []) this.cancelRetry(uuid, id);
    for (const d of outcome.deferred ?? []) this.armRetry(uuid, d.id, d.retryAfterMs);
  }
}
