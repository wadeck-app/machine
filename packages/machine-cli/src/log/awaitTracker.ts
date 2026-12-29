import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { awaitProgress, createAwait, reduceAwait, type AwaitAuditEntry, type AwaitMachineRef, type AwaitOutcomeBody, type AwaitSleeperRef, type AwaitState, type AwaitView, type Json } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from '../fsutil.js';
import type { LogSettings } from './logSettings.js';
import { logDir } from './logStores.js';

// Origin side of an awaited call (awaited-call.md sections 2.3 to 2.5, W4). The pure reducer is machine-core `awaitAggregate`; this file adds what it cannot do:
// the persistent store (`<configDir>/log/awaits.json`), the clock, the liveness probes of the silent machines, the audit lines. Clock and probe are injected.
// Wired: `receiveOutcome` is called by the log service for every received `log-outcome` (implied by enrolment, D-LOG-OUTCOME-IMPLIED) and for the origin's own
// outcome; `start`, `decided` and `fail` by the log service for a call submitted with `{ awaited: true }` (W5); `step` by the timer of the daemon (distributeCommands.ts);
// `watch` by the daemon command `distributeWatch`, `release` by `distributeRelease`.

export interface AwaitRecord {
  state: AwaitState;
  /** Grows by one at every change of the state: the long-poll of the daemon commands (W5) asks "anything past revision n". */
  revision: number;
  /** The command was never decided here (maxAttempts exhausted, or the proposal stopped): final, the outcome is unknown only until it is submitted again. */
  failure?: { cause: string; fix: string };
}

export interface AwaitStore {
  read(): AwaitRecord[];
  write(records: AwaitRecord[]): void;
}

export class MemoryAwaitStore implements AwaitStore {
  records: AwaitRecord[] = [];
  read(): AwaitRecord[] {
    return structuredClone(this.records);
  }
  write(records: AwaitRecord[]): void {
    this.records = structuredClone(records);
  }
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export class FileAwaitStore implements AwaitStore {
  private readonly file: string;
  constructor(configDir: string) {
    this.file = join(logDir(configDir), 'awaits.json');
  }
  read(): AwaitRecord[] {
    if (!existsSync(this.file)) {
      return [];
    }
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!isObject(raw) || raw['v'] !== 1 || !Array.isArray(raw['records'])) {
        throw new Error('unexpected shape');
      }
      for (const r of raw['records'] as unknown[]) {
        const s = isObject(r) ? r['state'] : undefined;
        if (!isObject(r) || !Number.isSafeInteger(r['revision']) || !isObject(s) || typeof s['id'] !== 'string' || !isObject(s['settings']) || !Array.isArray(s['awake']) || !Array.isArray(s['asleep']) || !isObject(s['outcomes']) || !isObject(s['bonus'])) {
          throw new Error('a record is not { state, revision }');
        }
      }
      return raw['records'] as AwaitRecord[];
    } catch (e) {
      throw new Error(`${this.file} is corrupt or invalid (${(e as Error).message}): it holds the awaited calls submitted on this machine and the outcomes reported so far. It is NOT replaced by an empty one. Restore it from a backup, or move it aside once you accept to lose those results (the commands themselves are in the log and unaffected)`);
    }
  }
  write(records: AwaitRecord[]): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    withFileLock(this.file, () => writeFileAtomic(this.file, `${JSON.stringify({ v: 1, records })}\n`, 0o600));
  }
}

export interface AwaitTrackerDeps {
  store: AwaitStore;
  /** Read once per await at `start` (thresholds are frozen with the await); `resultHistory` bounds the stored awaits. */
  settings: LogSettings;
  /** Wall clock in ms. */
  now: () => number;
  /** This machine's uuid: its outcome comes from its own apply, it is never probed. */
  self: string;
  /** The same probe function as the proposer loop (`probe()` of the log service): true = the machine answered. */
  probe: (uuid: string) => Promise<boolean>;
  audit: (record: Record<string, Json>) => void;
}

export interface AwaitRead {
  revision: number;
  /** True once the call resolved or rejected (a late outcome still shows in `view`, never changes this). */
  settled: boolean;
  view: AwaitView;
  failure?: { cause: string; fix: string };
  /** This machine's uuid: which entry of the view is the caller's machine. */
  self: string;
}

export class AwaitTracker {
  private readonly records = new Map<string, AwaitRecord>();
  /** Next probe time per `id/node` (memory only: after a restart the first probe is one interval away). */
  private readonly nextProbe = new Map<string, number>();
  /** Outcomes refused as `unknown-await` per sender (memory only, this run). */
  private readonly rejects = new Map<string, number>();
  /** Held `watch` requests per id: woken at every change of the record. */
  private readonly waiters = new Map<string, Set<() => void>>();
  /** The same held requests by the identity of their caller, for `release`. */
  private readonly held = new Map<string, () => void>();
  /** Callers released before their watch arrived (the two requests travel on two connections); bounded by awaitMaxWatchers. */
  private readonly released = new Set<string>();

  constructor(private readonly deps: AwaitTrackerDeps) {
    for (const r of deps.store.read()) {
      this.records.set(r.state.id, r);
    }
  }

  /** `awake` includes this machine. Throws when the id is already tracked: a proposal id is submitted once. */
  start(input: { id: string; awake: AwaitMachineRef[]; asleep: AwaitSleeperRef[] }): void {
    if (this.records.has(input.id)) {
      throw new Error(`the await ${input.id} already exists on this machine: a proposal id is submitted once, read its result instead`);
    }
    const s = this.deps.settings;
    const state = createAwait({ ...input, submittedAt: this.deps.now(), settings: { probeMisses: s.awaitProbeMisses, ceilingMs: s.awaitCeilingSeconds * 1000, maxReasonChars: s.awaitMaxReasonChars } });
    this.records.set(input.id, { state, revision: 1 });
    this.bound();
    this.save();
  }

  /** The proposal ended without a decision (maxAttempts exhausted): final, with the cause and the fix of the log service. No-op for an unknown or already settled call. */
  fail(id: string, failure: { cause: string; fix: string }): void {
    const rec = this.records.get(id);
    if (rec === undefined || rec.failure !== undefined || rec.state.settled !== undefined) {
      return;
    }
    this.records.set(id, { ...rec, failure, revision: rec.revision + 1 });
    // a held request has no timer: it is answered even when the save fails (the change is in memory)
    try {
      this.save();
      this.deps.audit({ ts: this.ts(), event: 'log.await.not-decided', id, cause: 'proposal-failed' });
    } finally {
      this.wake(id);
    }
  }

  /**
   * The held request of `distributeWatch`: resolves with the record as soon as its revision is past `afterRevision`, or at once when the call is final. No timer: the ceiling
   * (`step`) ends a call that nothing else changes. Undefined for an unknown or forgotten id. State, not events: any revision can be asked again.
   */
  watch(id: string, afterRevision: number, watcher?: string): Promise<AwaitRead | undefined> {
    const now = this.read(id);
    const givenUp = watcher !== undefined && this.released.delete(watcher);
    if (now === undefined || now.revision > afterRevision || now.settled || givenUp) {
      return Promise.resolve(now);
    }
    return new Promise((resolve) => {
      const waiters = this.waiters.get(id) ?? new Set<() => void>();
      this.waiters.set(id, waiters);
      const release = (): void => {
        waiters.delete(release);
        if (watcher !== undefined) {
          this.held.delete(watcher);
        }
        resolve(this.read(id));
      };
      waiters.add(release);
      if (watcher !== undefined) {
        this.held.set(watcher, release);
      }
    });
  }

  /** The caller of `watcher` gave up (abort, end of its wait): its held request, and only its, answers now with the record as it is. */
  release(watcher: string): void {
    const release = this.held.get(watcher);
    if (release !== undefined) {
      release();
      return;
    }
    this.released.add(watcher);
    for (const oldest of this.released) {
      if (this.released.size <= this.deps.settings.awaitMaxWatchers) {
        break;
      }
      this.released.delete(oldest);
    }
  }

  /** Daemon stop: ends every held request now (each answers with the record as it is). */
  close(): void {
    for (const id of [...this.waiters.keys()]) this.wake(id);
  }

  /** The command was decided at `index`. */
  decided(id: string, index: number): void {
    this.apply(id, { kind: 'decided', index });
  }

  /** Handler of a `log-outcome` already authenticated by the envelope (`node` = the signer). Never throws: a refused outcome is audited. */
  receiveOutcome(node: string, body: AwaitOutcomeBody): void {
    if (!this.records.has(body.proposalId)) {
      // a sender cannot fill the audit log: past the cap (this run, per sender) one line says so and the rest is dropped
      const n = (this.rejects.get(node) ?? 0) + 1;
      this.rejects.set(node, n);
      const cap = this.deps.settings.awaitMaxRejectsPerSender;
      if (n <= cap) {
        this.deps.audit({ ts: this.ts(), event: 'log.outcome.rejected', node, proposalId: String(body.proposalId), cause: 'unknown-await' });
      } else if (n === cap + 1) {
        this.deps.audit({ ts: this.ts(), event: 'log.outcome.flood', node, cap, cause: 'more outcomes for unknown calls than log.awaitMaxRejectsPerSender: the next ones from this machine are not listed until the daemon restarts' });
      }
      return;
    }
    this.apply(body.proposalId, { kind: 'outcome', node, body });
  }

  /** One pass: moves the clock (ceiling), then probes the silent machines that are due. Called by a timer of the daemon; tests call it by hand. */
  async step(): Promise<void> {
    for (const id of [...this.records.keys()]) {
      this.apply(id, { kind: 'tick', now: this.deps.now() });
      const rec = this.records.get(id)!;
      if (rec.failure !== undefined || rec.state.settled !== undefined || rec.state.index === undefined) {
        continue;
      }
      for (const m of rec.state.awake) {
        if (m.uuid === this.deps.self || this.records.get(id)!.state.settled !== undefined) {
          continue;
        }
        const s = this.records.get(id)!.state;
        if (s.outcomes[m.uuid] !== undefined || s.unreachable[m.uuid] !== undefined) {
          continue;
        }
        const key = `${id}/${m.uuid}`;
        const due = this.nextProbe.get(key);
        const now = this.deps.now();
        if (due === undefined) {
          this.nextProbe.set(key, now + this.deps.settings.awaitProbeIntervalMs);
          continue;
        }
        if (now < due) {
          continue;
        }
        this.nextProbe.set(key, now + this.deps.settings.awaitProbeIntervalMs);
        let ok = false;
        try {
          ok = await this.deps.probe(m.uuid);
        } catch (e) {
          this.deps.audit({ ts: this.ts(), event: 'log.await.probe-error', id, node: m.uuid, error: (e as Error).message });
        }
        this.apply(id, { kind: 'probe', node: m.uuid, ok, at: this.deps.now() });
      }
    }
  }

  /** The reduced state for the daemon commands (W5), undefined for an unknown id (never tracked, or forgotten past `resultHistory`). */
  read(id: string): AwaitRead | undefined {
    const rec = this.records.get(id);
    return rec === undefined ? undefined : { revision: rec.revision, settled: rec.state.settled !== undefined || rec.failure !== undefined, view: awaitProgress(rec.state), self: this.deps.self, ...(rec.failure !== undefined ? { failure: rec.failure } : {}) };
  }

  /** Ids with a call still awaited (the daemon timer runs `step` while this is not empty). */
  open(): string[] {
    return [...this.records.values()].filter((r) => r.state.settled === undefined && r.failure === undefined).map((r) => r.state.id);
  }

  private wake(id: string): void {
    for (const release of [...(this.waiters.get(id) ?? [])]) release();
  }

  private apply(id: string, event: Parameters<typeof reduceAwait>[1]): void {
    const rec = this.records.get(id);
    if (rec === undefined) {
      throw new Error(`no await ${id} on this machine: start it before reporting a decision, a probe or a tick`);
    }
    const before = rec.state;
    const after = reduceAwait(before, event);
    if (JSON.stringify(after) === JSON.stringify(before)) {
      return;
    }
    this.records.set(id, { ...rec, state: after, revision: rec.revision + 1 });
    // as in fail(): a failed save must not leave the request held
    try {
      this.save();
      this.auditChange(before, after);
    } finally {
      this.wake(id);
    }
  }

  // Lines carry ids, node, code and cause only: never a reason text or args (hard rule 8).
  private auditChange(before: AwaitState, after: AwaitState): void {
    const line = (event: string, extra: Record<string, Json>): void => this.deps.audit({ ts: this.ts(), event, id: after.id, ...extra });
    for (const e of after.audit.slice(before.audit.length) as AwaitAuditEntry[]) {
      line(e.kind === 'outcome-conflict' ? 'log.outcome.conflict' : 'log.outcome.rejected', { node: e.node, proposalId: e.proposalId, ...(e.kind === 'outcome-rejected' ? { cause: e.cause } : {}) });
    }
    for (const [node, u] of Object.entries(after.unreachable)) {
      if (before.unreachable[node] === undefined) {
        line('log.await.unreachable', { node, code: u.code });
      }
    }
    if (before.settled === undefined && after.settled !== undefined) {
      line(after.settled.kind === 'not-decided' ? 'log.await.not-decided' : 'log.await.settled', {});
    }
  }

  // Oldest settled awaits are forgotten first (an open one is waited on); only when all are open, the oldest open one.
  private bound(): void {
    const max = this.deps.settings.resultHistory;
    while (this.records.size > max) {
      const all = [...this.records.values()].sort((a, b) => a.state.submittedAt - b.state.submittedAt);
      const victim = all.find((r) => r.state.settled !== undefined || r.failure !== undefined) ?? all[0]!;
      this.records.delete(victim.state.id);
      this.wake(victim.state.id);
    }
  }

  private save(): void {
    this.deps.store.write([...this.records.values()]);
  }

  private ts(): string {
    return new Date(this.deps.now()).toISOString();
  }
}
