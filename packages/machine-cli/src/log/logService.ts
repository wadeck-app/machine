import { randomUUID } from 'node:crypto';
import { type AcceptReply, ATTACHMENT_SUPPORT_LEVEL, saysAttachmentSupport, type Ballot,buildOutcomeBody, checkCommandOrigin, type CounterStore, type DecidedEntry, type DecidedStore, type DecisionCertificate, decodeOutcomeBody, getErrorMessage, isRecord, type Json, LOG_TOPICS, OrderedLog, type PrepareReply, Proposer, randomizedBackoffMs, signCommand, type SlotValue, TOPIC_PATTERN, type Transport, Voter, type VoterStore } from '@wadeck-app/machine-core';
import type { AwaitTracker } from './awaitTracker.js';
import type { LogSettings } from './logSettings.js';
import type { AppliedOutcome, AppliedState, AppliedStore, DivergentSince, PendingRecord, PendingStore } from './logStores.js';

// The ordered log of this machine (daemon side, v1 happy path): Paxos per slot over the app-message wire, on top of the machine-core block 6 (voter, proposer,
// certificates, ordered log). Quorum = strictly more than half of the machines REACHED by a fresh probe when a proposal starts (the reached set R, carried by the
// prepare/accept messages and stored with the certificate); sleepers are neither counted nor woken. Several proposers at once are normal: ballots, nacks, a randomized
// backoff, adoption of an already accepted value; a proposer that loses a slot to another value proposes its command again at the next slot (same proposalId).
// Restart: the proposals submitted here and not yet applied are kept in <configDir>/log/pending.json and driven again at start() with the same proposalId (a command
// decided elsewhere meanwhile is found by `findProposal`: no second slot). Crash window of an applier: `started(index)` is persisted BEFORE the call and cleared WITH the
// cursor; an index found `started` at start-up is called again only when its applier declares `idempotent`, else it is recorded failed (in doubt) and the log goes on.
// NOT built (v1): membership, compaction, forks, orphan-slot recovery beyond catch-up, partitions (two disjoint reached
// sets can decide two values for one slot: the user accepted this, D-LOG-10/11).

export interface AppliedCommand {
  index: number;
  proposalId: string;
  /** The machine that submitted the command: authenticated, every voter checked the origin signature over proposalId, origin, topic and args against the key registered for it (a compromised enrolled machine still signs as itself). */
  origin: string;
  /** The machine whose ballot decided the slot (certificate.ballot.proposer): authenticated by the ballot signatures. Can differ from `origin`, and from the submitter when the ballot adopted another proposer's value. */
  proposer: string;
  self: string;
  at: number;
  /** True when this apply is a replay for the tool: the index was decided before this process started (applied after a restart or while the machine was off), or the entry was learned through a log fetch and not through the live decide round. False otherwise. */
  catchup: boolean;
  topic: string;
  args: unknown;
}

const IGNORED_SHOWN = 5;

/** The internal topic of a replicated alias command `{ text, stdin? }` (D-LOG-12): applied by the daemon itself (cmdApplier.ts), never by an external applier. */
export const CMD_TOPIC = 'cmd';
/** Called once per decided command, in index order, only after the decision. A crash between the call and the persisted cursor calls it AGAIN for the same index, but only when `idempotent` is true. */
export interface LogApplier {
  /**
   * True when calling `apply` twice for the same `cmd.index` / `cmd.proposalId` leaves the same state as once (the tool stores the position with the effect, or dedupes on
   * the proposalId). Declared by the tool, never guessed: without it a crash between the effect and the cursor records the command as failed (in doubt) instead of calling again.
   */
  idempotent?: boolean;
  /** Same as `idempotent`, for the commands whose args it says so (a message to an actor: the queue drops a slot it already holds). */
  idempotentFor?(args: unknown): boolean;
  apply(cmd: AppliedCommand): void | ApplyHint | Promise<void | ApplyHint>;
}
/** What an applier can return to end a command otherwise than done/failed: `refused` (the tool's own deterministic rule, recorded as done with the reason: not a failure) or `unsupported` (recorded failed, kind unsupported). */
/** `deferred`: the command is stored for later (queue of an actor): nothing is reported until `settleDeferred`. */
export type ApplyHint = ({ kind: 'done'; note?: string } | { kind: 'refused'; reason: string } | { kind: 'unsupported'; reason: string; fix: string } | { kind: 'deferred'; reason: string }) & ApplyDetail;
/** What an applier knows about the run, kept in the outcome (awaited-call.md section 2.3): all optional, nothing is invented when the applier reports none. */
export interface ApplyDetail {
  code?: string;
  exit?: number;
  durationMs?: number;
  /** ISO spawn time. */
  startedAt?: string;
}
/** A failure of an applier that carries its detail (code, exit, ...): the message is the cause and the fix, as for any thrown error. */
export class ApplyFailure extends Error {
  constructor(
    message: string,
    readonly detail: ApplyDetail,
  ) {
    super(message);
    this.name = 'ApplyFailure';
  }
}
const detailOf = (d: ApplyDetail): ApplyDetail => ({ ...(d.code !== undefined ? { code: d.code } : {}), ...(d.exit !== undefined ? { exit: d.exit } : {}), ...(d.durationMs !== undefined ? { durationMs: d.durationMs } : {}), ...(d.startedAt !== undefined ? { startedAt: d.startedAt } : {}) });
export type OutcomeKind = 'refused' | 'unsupported' | 'ignored';
export type LogResult = ApplyDetail & { state: 'pending' | 'done' | 'failed'; kind?: OutcomeKind; reason?: string; fix?: string; index?: number; /** done: what the tool printed on stderr while succeeding (a warning). */ note?: string; /** This machine's marker when it is divergent (the same on every answer). */ divergent?: DivergentSince };
/** How far the apply is behind the decided log here, and the divergent marker. */
/** `lastNote`: the newest note a done command left on this machine (a slow tool, a stderr warning), among the kept outcomes. */
export type LogStatus = { applied: number; decided: number; divergentSince?: DivergentSince; lastNote?: { index: number; note: string }; /** The newest messages an actor (or a skip) dropped here, newest first. */ ignored?: Array<{ index: number; id: string; reason: string }>; /** The newest messages removed because no machine holds a file of theirs, newest first. */ lost?: Array<{ index: number; id: string; reason: string }> };
export interface LogService {
  /** Returns the proposalId when the proposal is queued/started. `awaited`: the origin tracker is started with the awake set of the first probe BEFORE this returns (awaited-call.md section 2.4). */
  submit(cmd: { topic: string; args: unknown }, options?: { awaited?: boolean }): Promise<{ id: string }>;
  /** done when decided AND applied here; pending with the reason; failed with the cause and the fix. */
  result(id: string): LogResult;
  registerApplier(topic: string, applier: LogApplier): void;
}

export type LogTopic = (typeof LOG_TOPICS)[number];

/** The genesis anchor: the same constant on every machine (`prev` of slot 1 is its hash, `at` floor 0). */
/** The reason recorded for a decided command whose topic has no applier here (only `cmd` has one in the product). */
export const noApplierReason = (topic: string): string => `no applier is registered on this machine for the topic "${topic}"`;

/** Added to the fix of the first failed apply: the log has no resync, so the admin must know what stays to do. */
const NO_RESYNC_FIX = 'There is no resync: a failed command is never replayed here. Repair the state of the tool on this machine (the tool owner, or re-create the replicated state), then clear this marker with: machine distribute status --acknowledge';

export const LOG_GENESIS ={ hash: 'machine-ordered-log-genesis-v1', at: 0 };

export interface LogWire {
  /** Best effort, NEVER queued: resolves when the machine acknowledged; rejects (with the cause) when it did not, and nothing is kept for a retry (a machine that missed it catches up with log-fetch). */
  send(to: string, topic: LogTopic, payload: Uint8Array, lifetimeSeconds: number): Promise<void>;
}

export interface LogServiceDeps {
  self: { uuid: string; privateKeyPkcs8: Uint8Array };
  /** `pending` keeps the proposals across a restart; without it they are lost at restart (the service says so at start). */
  stores: { voter: VoterStore; counter: CounterStore; decided: DecidedStore; applied: AppliedStore; pending?: PendingStore };
  wire: LogWire;
  /**
   * Node side of an awaited call: sends the `log-outcome` to the submitter through the app-message OUTBOX (resolves when the report is acknowledged or durably queued,
   * the outbox retries it while the origin is off). Without it no outcome is reported (said at start).
   */
  report?: { send(to: string, payload: Uint8Array, lifetimeSeconds: number): Promise<void> };
  /** Origin side: where a received `log-outcome` goes. Without it a received `log-outcome` is refused with the cause. */
  awaits?: Pick<AwaitTracker, 'receiveOutcome'> & Partial<Pick<AwaitTracker, 'start' | 'decided' | 'fail' | 'read'>>;
  /** Uuids of the machines this one leaves aside (log.leftAside): in the sleepers of an awaited call with the code `left-aside`. */
  asideMachines?: () => string[];
  /**
   * Attachments (attachments.md section 6): `done` rides on `log-fetch` and `log-entries`, optional both ways (an older build ignores it and sends none).
   * `done(applied)` is what this machine reports, `peerDone` is told what a peer reported (it must not throw).
   */
  files?: { done: (applied: number) => number; peerDone: (uuid: string, done: number) => void };
  /** Told on every `log-fetch` and `log-entries` of a peer whether it says it supports attachments (it must not throw). */
  support?: (uuid: string, supports: boolean) => void;
  /** The other registered machines. */
  peers: () => string[];
  /** The other machines that answer a FRESH probe now (the cached reachability can be 30 s stale). */
  probe: () => Promise<string[]>;
  resolveKey: (uuid: string) => string | undefined;
  nameOf?: (uuid: string) => string;
  /** Epoch seconds. */
  now: () => number;
  settings: () => LogSettings;
  random: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

type Certificate = DecisionCertificate & { reached: string[] };
interface Learned {
  certificate: Certificate;
  value: SlotValue;
}
interface Proposal {
  id: string;
  command: SlotValue['command'];
  reason: string;
  failed?: { cause: string; fix: string };
  /** Submitted with `{ awaited: true }`: the origin tracker is started at the first probe. */
  awaited?: boolean;
  /** Resolves when the await is started (first probe done) or the proposal ended: `submit` returns after it. */
  awaitReady?: () => void;
  decidedAt?: number;
  /** Rounds spent so far, persisted (informational). */
  attempts: number;
}
interface Pending {
  to: string;
  settle: (reply: unknown) => void;
}

const FUTURE_MAX = 256;
const REPLY_KINDS_PREPARE = ['promise', 'nack', 'decided', 'refuse'];
const REPLY_KINDS_ACCEPT = ['accepted', 'nack', 'decided', 'refuse'];

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function decode(topic: string, bytes: Uint8Array): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw new Error(`log message "${topic}" is not valid JSON: the sender runs an incompatible build; update it with \`machine cli update\``);
  }
  if (!isObject(raw)) {
    throw new Error(`log message "${topic}" is not an object: the sender runs an incompatible build; update it with \`machine cli update\``);
  }
  return raw;
}
const need = (cond: boolean, topic: string, what: string): void => {
  if (!cond) {
    throw new Error(`log message "${topic}" is malformed (${what}): the sender runs an incompatible build; update it with \`machine cli update\``);
  }
};
const wholeSlot = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1;
const isBallot = (x: unknown): x is Ballot => isObject(x) && Number.isSafeInteger(x['counter']) && typeof x['proposer'] === 'string' && (x['proposer'] as string).length > 0;
const isReached = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.length <= 64 && x.every((m) => typeof m === 'string' && m.length > 0) && new Set(x).size === x.length;
const isCertificate = (x: unknown): x is Certificate => isObject(x) && wholeSlot(x['slot']) && isReached(x['reached']) && Array.isArray(x['signatures']) && isBallot(x['ballot']) && typeof x['valueHash'] === 'string';
const isValue = (x: unknown): x is SlotValue => isObject(x) && wholeSlot(x['index']) && typeof x['prev'] === 'string' && Number.isSafeInteger(x['at']) && isObject(x['command']) && typeof x['command']['proposalId'] === 'string';

export class LogNode implements LogService {
  private readonly log: OrderedLog;
  private readonly voter: Voter;
  private readonly proposer: Proposer;
  /** Voting set seen by the voter and by `log.decide`: only set inside `exclusive`. */
  private voterSet: readonly string[] = [];
  /** Voting set read by the proposer synchronously when it starts a phase. */
  private proposerSet: readonly string[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private readonly pending = new Map<string, Pending>();
  private readonly future = new Map<number, Learned>();
  private readonly appliers = new Map<string, LogApplier>();
  private readonly proposals = new Map<string, Proposal>();
  private readonly driving = new Set<string>();
  private readonly fetching = new Map<string, Promise<boolean>>();
  private readonly lastContact = new Map<string, number>();
  /** Why the last message to a peer was not taken (a peer on an older build refuses the new messages): shown in the reason of a command that finds no quorum. */
  private readonly sendFailure = new Map<string, string>();
  private applied: AppliedState;
  /** Slots learned through `log-entries` (or an 'already decided' answer) in this process, not through a live decide round. */
  private readonly fetchedSlots = new Set<number>();
  /** The last decided index when this process started: an index up to it is applied after a restart or while this machine was off. */
  private decidedAtStart: Promise<number> = Promise.resolve(0);
  private synced = false;
  private started = false;
  private stopped = false;
  private applying: Promise<void> | undefined;
  private applyAgain = false;
  private syncing: Promise<boolean> | undefined;
  /** Outcomes being sent now (a report is never sent twice at once). */
  private readonly reporting = new Set<string>();

  constructor(private readonly deps: LogServiceDeps) {
    const { stores } = deps;
    this.applied = stores.applied.read();
    let changed = false;
    // a corrupt pending.json throws here, naming the file: the daemon does not start on a state it cannot trust
    for (const r of stores.pending?.read() ?? []) {
      // crash between the applied write and the removal of the record: the outcome stands, the record is dropped
      if (this.applied.results[r.proposalId] !== undefined) {
        changed = true;
        continue;
      }
      // a command queued before the restart is checked again: its signature may be missing (older build) or made with a key that was re-registered since, every voter would refuse it
      let failed = r.failed;
      if (failed === undefined) {
        const check = checkCommandOrigin(r.command, deps.resolveKey);
        if (!check.ok) {
          failed = { cause: `the command was queued before the restart but can no longer be decided: ${check.cause}`, fix: 'nothing was applied: submit the command again with `machine distribute` (a new submit signs it with the current key)' };
          changed = true;
        }
      }
      this.proposals.set(r.proposalId, { id: r.proposalId, command: r.command, reason: 'queued again after a daemon restart', attempts: r.attempts, ...(failed !== undefined ? { failed } : {}) });
    }
    if (changed) {
      this.persist();
    }
    this.log = new OrderedLog({ store: stores.decided, genesis: LOG_GENESIS, votingSetFor: () => this.voterSet, resolveKey: deps.resolveKey });
    this.voter = new Voter({
      self: deps.self.uuid,
      privateKeyPkcs8: deps.self.privateKeyPkcs8,
      store: stores.voter,
      log: this.log,
      genesis: LOG_GENESIS,
      votingSetFor: () => this.voterSet,
      clock: () => deps.now(),
      skewSeconds: () => deps.settings().skewBoundSeconds,
      checkCommand: (c) => {
        if (typeof c['topic'] !== 'string' || !TOPIC_PATTERN.test(c['topic'])) {
          return { ok: false, cause: `the command topic ${JSON.stringify(c['topic'])} is not a valid topic`, fix: 'the submitting tool must name a topic matching ' + String(TOPIC_PATTERN) };
        }
        return checkCommandOrigin(c, deps.resolveKey);
      },
    });
    this.proposer = new Proposer({ self: deps.self.uuid, counterStore: stores.counter, votingSetFor: () => this.proposerSet, resolveKey: deps.resolveKey });
  }

  // ---- public interface ----

  registerApplier(topic: string, applier: LogApplier): void {
    if (!TOPIC_PATTERN.test(topic)) {
      throw new Error(`log applier: topic "${topic}" must match ${String(TOPIC_PATTERN)}`);
    }
    if (this.appliers.has(topic)) {
      throw new Error(`log applier: the topic "${topic}" already has an applier: a topic has exactly one, change the code that registers the second one`);
    }
    this.appliers.set(topic, applier);
  }

  async submit(cmd: { topic: string; args: unknown }, options: { awaited?: boolean } = {}): Promise<{ id: string }> {
    if (options.awaited === true && this.deps.awaits?.start === undefined) {
      throw new Error('log submit: an awaited call needs the awaits tracker (no tracker with start() is wired on this machine). Fix: update this machine (`machine cli update`) and restart its daemon');
    }
    if (typeof cmd?.topic !== 'string' || !TOPIC_PATTERN.test(cmd.topic)) {
      throw new Error(`log submit: topic ${JSON.stringify(cmd?.topic)} must match ${String(TOPIC_PATTERN)}: give the topic of the registered applier`);
    }
    let size: number;
    try {
      size = Buffer.byteLength(JSON.stringify(cmd.args ?? null));
    } catch (e) {
      throw new Error(`log submit: the arguments of "${cmd.topic}" are not JSON (${getErrorMessage(e)}): pass plain JSON values`);
    }
    const max = this.deps.settings().maxCommandBytes;
    if (size > max) {
      throw new Error(`log submit: the arguments of "${cmd.topic}" are ${size} bytes, the limit is ${max} (log.maxCommandBytes of log-settings.json): send a reference (an id) and keep the data outside the log`);
    }
    const id = randomUUID();
    // signed by this machine as origin: every voter checks it, the applier can trust `origin`
    const command = signCommand({ proposalId: id, topic: cmd.topic, args: (cmd.args ?? null) as Json, origin: this.deps.self.uuid }, this.deps.self.privateKeyPkcs8);
    const proposal: Proposal = { id, command, reason: 'queued', attempts: 0 };
    this.proposals.set(id, proposal);
    // persisted BEFORE the id is returned: an id the caller holds survives a restart
    try {
      this.persist();
    } catch (e) {
      this.proposals.delete(id);
      throw new Error(`log submit: the proposal could not be saved (${getErrorMessage(e)}): fix the cause named there (disk full, rights on <configDir>/log), then submit again`);
    }
    const ready = options.awaited === true ? new Promise<void>((resolve) => (proposal.awaitReady = resolve)) : undefined;
    if (options.awaited === true) {
      proposal.awaited = true;
    }
    this.launch(proposal);
    if (ready !== undefined) {
      await ready;
      if (this.deps.awaits!.read!(id) === undefined) {
        throw new Error(`log submit: the command ${id} was submitted but its awaited call could not be started (${proposal.failed?.cause ?? 'the first probe did not complete'}): read its result with \`machine distribute result ${id}\`, do not resubmit blindly`);
      }
    }
    return { id };
  }

  /** Freezes A and S at the first probe (awaited-call.md section 2.4): once per call, also after a restart that already holds the record. */
  private startAwait(p: Proposal, reached: readonly string[]): void {
    const { awaits } = this.deps;
    try {
      if (awaits?.start !== undefined && awaits.read !== undefined && awaits.read(p.id) === undefined) {
        const aside = this.deps.asideMachines?.() ?? [];
        const ref = (uuid: string) => ({ uuid, name: this.name(uuid) });
        const asleep = [...new Set([...this.deps.peers(), ...aside])].filter((u) => !reached.includes(u)).map((u) => ({ ...ref(u), ...(aside.includes(u) ? { leftAside: true } : {}) }));
        awaits.start({ id: p.id, awake: reached.map(ref), asleep });
      }
    } catch (e) {
      this.deps.log(`[warn] log: the awaited call ${p.id} could not be started: ${getErrorMessage(e)}`);
    } finally {
      p.awaitReady?.();
    }
  }

  private awaitDecided(p: Proposal, index: number): void {
    // by the record, not by the flag: a proposal queued again after a restart has lost its flag but its await is stored
    if (this.deps.awaits?.read?.(p.id) !== undefined) {
      this.deps.awaits.decided?.(p.id, index);
    }
  }

  private launch(proposal: Proposal): void {
    if (this.driving.has(proposal.id)) {
      return;
    }
    this.driving.add(proposal.id);
    void this.drive(proposal)
      .catch((e) => {
        proposal.failed = { cause: `the proposal stopped on an internal error: ${getErrorMessage(e)}`, fix: 'read the daemon log of this machine; fix the cause named there, then submit the command again (nothing was applied)' };
        this.deps.log(`[warn] log: proposal ${proposal.id} stopped: ${getErrorMessage(e)}`);
      })
      .then(() => {
        if (proposal.failed !== undefined) {
          this.persist();
          // the awaited call ends here: final, with the cause and the fix (no ceiling to wait for)
          this.deps.awaits?.fail?.(proposal.id, proposal.failed);
        }
      })
      .catch((e) => this.deps.log(`[warn] log: the failure of proposal ${proposal.id} could not be saved: ${getErrorMessage(e)}`))
      .finally(() => {
        this.driving.delete(proposal.id);
        proposal.awaitReady?.();
      });
  }

  /** The proposals not applied yet (and the failed ones, newest `resultHistory`) go to pending.json. A stopped service never writes: the next one owns the file. */
  private persist(): void {
    const store = this.deps.stores.pending;
    if (store === undefined || this.stopped) {
      return;
    }
    const live: PendingRecord[] = [];
    const failed: PendingRecord[] = [];
    for (const p of this.proposals.values()) {
      const base = { proposalId: p.id, command: p.command, attempts: p.attempts };
      if (p.failed !== undefined) {
        failed.push({ ...base, state: 'failed', failed: p.failed });
      } else {
        live.push({ ...base, state: 'pending' });
      }
    }
    store.write([...live, ...failed.slice(-this.deps.settings().resultHistory)]);
  }

  /** The stored marker, else the first failed result not acknowledged yet (a state written before the marker existed, or by a build that did not set it). */
  private divergence(): DivergentSince | undefined {
    if (this.applied.divergentSince !== undefined) {
      return this.applied.divergentSince;
    }
    const through = this.applied.acknowledgedThrough ?? 0;
    let first: [string, AppliedOutcome] | undefined;
    for (const e of Object.entries(this.applied.results)) if (e[1].state === 'failed' && e[1].index > through && (first === undefined || e[1].index < first[1].index)) {
      first = e;
    }
    return first === undefined ? undefined : { index: first[1].index, cause: String(first[1].reason), fix: 'If the tool state is fine since then (a later command of the tool succeeded): machine distribute status --acknowledge. Otherwise repair the state of the tool on this machine first: a failed command is never replayed here' };
  }

  result(id: string): LogResult {
    const divergent = this.divergence();
    return { ...this.outcomeOf(id), ...(divergent !== undefined ? { divergent } : {}) };
  }

  async status(): Promise<LogStatus> {
    const divergentSince = this.divergence();
    let lastNote: { index: number; note: string } | undefined;
    for (const o of Object.values(this.applied.results)) if (o.note !== undefined && (lastNote === undefined || o.index > lastNote.index)) {
      lastNote = { index: o.index, note: o.note };
    }
    const newest = (matches: (o: AppliedOutcome) => boolean): Array<{ index: number; id: string; reason: string }> =>
      Object.entries(this.applied.results)
        .filter(([, o]) => matches(o))
        .sort(([, a], [, b]) => b.index - a.index)
        .slice(0, IGNORED_SHOWN)
        .map(([id, o]) => ({ index: o.index, id, reason: o.reason ?? 'no reason given' }));
    const ignored = newest((o) => o.kind === 'ignored');
    const lost = newest((o) => o.code === 'attachment-lost');
    return { applied: this.applied.applied, decided: await this.deps.stores.decided.last(), ...(divergentSince !== undefined ? { divergentSince } : {}), ...(lastNote !== undefined ? { lastNote } : {}), ...(ignored.length > 0 ? { ignored } : {}), ...(lost.length > 0 ? { lost } : {}) };
  }

  /** Clears the divergent marker (the admin repaired the state of the tool here). Returns what was cleared, undefined when there was none. */
  acknowledge(): DivergentSince | undefined {
    const divergentSince = this.divergence();
    if (divergentSince === undefined) {
      return undefined;
    }
    const { divergentSince: _cleared, ...rest } = this.applied;
    const next: AppliedState = { ...rest, acknowledgedThrough: this.applied.applied };
    this.deps.stores.applied.write(next);
    this.applied = next;
    return divergentSince;
  }

  private outcomeOf(id: string): LogResult {
    const done =this.applied.results[id];
    if (done !== undefined) {
      const kind = done.kind === undefined ? {} : { kind: done.kind };
      const detail = detailOf(done);
      if (done.state === 'queued' || done.state === 'blocked') {
        return { state: 'pending', index: done.index, reason: done.reason ?? done.state };
      }
      if (done.state === 'failed') {
        return { state: 'failed', ...kind, index: done.index, ...(done.reason !== undefined ? { reason: done.reason } : {}), ...(done.fix !== undefined ? { fix: done.fix } : {}), ...detail };
      }
      return { state: 'done', ...kind, ...(done.reason !== undefined ? { reason: done.reason } : {}), ...(done.note !== undefined ? { note: done.note } : {}), index: done.index, ...detail };
    }
    const p = this.proposals.get(id);
    if (p === undefined) {
      return { state: 'failed', reason: `no command ${id} is known on this machine (it was not submitted here, or its outcome is older than the last ${this.deps.settings().resultHistory} kept: log.resultHistory)`, fix: 'if the command matters, check its effect, then submit it again (a command is applied at most once per proposalId, a new submit is a new command); raise log.resultHistory in log-settings.json to remember more outcomes' };
    }
    if (p.failed !== undefined) {
      return { state: 'failed', reason: p.failed.cause, fix: p.failed.fix };
    }
    return { state: 'pending', reason: p.decidedAt !== undefined ? `decided at slot ${p.decidedAt}, applying here` : p.reason, ...(p.decidedAt !== undefined ? { index: p.decidedAt } : {}) };
  }

  /** Starts the apply loop (the appliers are registered by now) and the first catch-up. */
  start(): void {
    this.started = true;
    this.stopped = false;
    this.decidedAtStart = this.deps.stores.decided.last();
    const d = this.divergence();
    if (d !== undefined) {
      this.deps.log(`[warn] ordered log: this machine is DIVERGENT since entry ${d.index}: ${d.cause}. Fix: ${d.fix}`);
    }
    if (this.deps.report === undefined) {
      this.deps.log('[warn] log: no report wire is wired: the outcomes applied here are not reported to the machine that submitted them (an awaited call shows this machine as unreachable). Fix: pass report (the app-message outbox) when the log service is created');
    } else {
      void this.reportPending().catch((e) => this.deps.log(`[warn] log: the unreported outcomes were not sent at start: ${getErrorMessage(e)}`));
    }
    if (this.deps.stores.pending === undefined) {
      this.deps.log('[warn] log: no pending store is wired: the proposals submitted here are lost when the daemon restarts. Fix: pass stores.pending (FilePendingStore) when the log service is created');
    }
    // every proposal kept at the last stop is driven again with the SAME proposalId (a command decided elsewhere meanwhile is found in the log: no second slot)
    for (const p of this.proposals.values()) if (p.failed === undefined) {
      this.launch(p);
    }
    this.kickApply();
    void this.ensureSynced().catch((e) => this.deps.log(`[warn] log: catch-up at start failed: ${getErrorMessage(e)}`));
  }

  stop(): void {
    this.stopped = true;
    for (const [rid, p] of this.pending) {
      this.pending.delete(rid);
      p.settle(undefined);
    }
  }

  /** A registered peer connected or spoke to this daemon: ask it for what this machine misses (rate limited per peer). */
  onPeerContact(uuid: string): void {
    if (!this.started || this.stopped || uuid === this.deps.self.uuid) {
      return;
    }
    const now = Date.now();
    const last = this.lastContact.get(uuid);
    if (last !== undefined && now - last < this.deps.settings().catchUpMinIntervalMs) {
      return;
    }
    this.lastContact.set(uuid, now);
    if (this.deps.report !== undefined) {
      void this.reportPending(uuid).catch((e) => this.deps.log(`[warn] log: the unreported outcomes were not sent to ${this.name(uuid)}: ${getErrorMessage(e)}`));
    }
    void this.catchUpFrom(uuid).catch((e) => this.deps.log(`[warn] log: catch-up from ${this.name(uuid)} failed: ${getErrorMessage(e)}`));
  }

  /** Catches up with these machines now, whatever the rate limit of the contacts; resolves when each answered or did not. Never wakes one. */
  async askPeers(uuids: readonly string[]): Promise<void> {
    await Promise.all(uuids.map((uuid) => this.catchUpFrom(uuid).catch((e) => this.deps.log(`[warn] log: catch-up from ${this.name(uuid)} failed: ${getErrorMessage(e)}`))));
  }

  /** Resolves when the apply loop has nothing more to do (tests, stop). */
  async applyIdle(): Promise<void> {
    while (this.applying !== undefined) await this.applying;
  }

  cursor(): Promise<number> {
    return this.deps.stores.decided.last();
  }
  appliedUpTo(): number {
    return this.applied.applied;
  }

  // ---- incoming wire messages ----

  /** The handler of the seven topics; `origin` is the authenticated sender. A throw refuses the message (the sender keeps it and sees the cause). */
  async handle(topic: string, origin: string, payload: Uint8Array): Promise<void> {
    const m = decode(topic, payload);
    switch (topic) {
      case 'log-prepare': {
        need(typeof m['rid'] === 'string' && wholeSlot(m['slot']) && isBallot(m['ballot']) && isReached(m['reached']), topic, 'expected { rid, slot, ballot, reached }');
        need((m['ballot'] as Ballot).proposer === origin, topic, `the ballot names ${String((m['ballot'] as Ballot).proposer)} but the sender is ${origin}`);
        const reply = await this.voteGate(m['slot'] as number, () => this.exclusive(m['reached'] as string[], () => this.voter.handlePrepare({ slot: m['slot'] as number, ballot: m['ballot'] as Ballot })));
        this.reply(origin, 'log-promise', { rid: m['rid'] as string, reply: reply as unknown as Json });
        this.catchUpIfBehind(origin, reply);
        return;
      }
      case 'log-accept': {
        need(typeof m['rid'] === 'string' && wholeSlot(m['slot']) && isBallot(m['ballot']) && isReached(m['reached']) && isValue(m['value']), topic, 'expected { rid, slot, ballot, reached, value }');
        need((m['ballot'] as Ballot).proposer === origin, topic, `the ballot names ${String((m['ballot'] as Ballot).proposer)} but the sender is ${origin}`);
        const reply = await this.voteGate(m['slot'] as number, () => this.exclusive(m['reached'] as string[], () => this.voter.handleAccept({ slot: m['slot'] as number, ballot: m['ballot'] as Ballot, value: m['value'] as SlotValue })));
        this.reply(origin, 'log-accepted', { rid: m['rid'] as string, reply: reply as unknown as Json });
        this.catchUpIfBehind(origin, reply);
        return;
      }
      case 'log-promise':
      case 'log-accepted': {
        need(typeof m['rid'] === 'string' && isObject(m['reply']) && (topic === 'log-promise' ? REPLY_KINDS_PREPARE : REPLY_KINDS_ACCEPT).includes(m['reply']['kind'] as string), topic, 'expected { rid, reply: { kind } }');
        this.settle(m['rid'] as string, origin, m['reply']);
        return;
      }
      case 'log-decide': {
        need(wholeSlot(m['slot']) && isCertificate(m['certificate']) && isValue(m['value']), topic, 'expected { slot, certificate, value }');
        const outcome = await this.learn(m['slot'] as number, m['certificate'] as Certificate, m['value'] as SlotValue);
        if (outcome === 'buffered') {
          void this.catchUpFrom(origin).catch((e) => this.deps.log(`[warn] log: catch-up from ${this.name(origin)} failed: ${getErrorMessage(e)}`));
        }
        return;
      }
      case 'log-fetch': {
        need(typeof m['rid'] === 'string' && wholeSlot(m['from']), topic, 'expected { rid, from }');
        this.learnDone(origin, m['done']);
        this.deps.support?.(origin, saysAttachmentSupport(m['attachments']));
        const { entries, last } = await this.page(m['from'] as number);
        this.reply(origin, 'log-entries', { rid: m['rid'] as string, last, entries: entries as unknown as Json, attachments: ATTACHMENT_SUPPORT_LEVEL, ...this.filesDone() });
        return;
      }
      case 'log-entries': {
        need(typeof m['rid'] === 'string' && Number.isSafeInteger(m['last']) && Array.isArray(m['entries']), topic, 'expected { rid, last, entries[] }');
        for (const raw of m['entries'] as unknown[]) {
          const e = isRecord(raw) ? raw : {};
          need(isObject(e) && wholeSlot(e['index']) && isCertificate(e['certificate']) && isValue(e['value']), topic, 'an entry is not { index, value, certificate }');
          await this.learn(e['index'] as number, e['certificate'] as Certificate, e['value'] as SlotValue, true);
        }
        this.learnDone(origin, m['done']);
        this.deps.support?.(origin, saysAttachmentSupport(m['attachments']));
        this.settle(m['rid'] as string, origin, m);
        return;
      }
      case 'log-outcome': {
        // the envelope signature proves `origin`; the body must speak for it (v1), and only a call submitted here is looked at (the tracker audits the rest)
        const d = decodeOutcomeBody(m, { maxReasonChars: this.deps.settings().awaitMaxReasonChars });
        if (!d.ok) {
          throw new Error(d.cause);
        }
        need(d.body.v !== 1 || d.body.node === origin, topic, `the body names ${d.body.node} but the sender is ${origin}`);
        if (this.deps.awaits === undefined) {
          throw new Error('log-outcome refused: this machine does not track awaited calls (no awaits tracker is wired). Fix: update this machine (`machine cli update`) and restart its daemon');
        }
        this.deps.awaits.receiveOutcome(origin, d.body);
        return;
      }
      default:
        throw new Error(`log: unknown topic "${topic}"`);
    }
  }

  private filesDone(): { done?: number } {
    return this.deps.files === undefined ? {} : { done: this.deps.files.done(this.applied.applied) };
  }

  /** The `done` of a catch-up message, when it has a usable one. */
  private learnDone(origin: string, done: unknown): void {
    if (typeof done === 'number' && Number.isSafeInteger(done) && done >= 0) {
      this.deps.files?.peerDone(origin, done);
    }
  }

  // ---- voter side ----

  /**
   * A machine that has not caught up since it started does not vote (the answer says why, the proposer proposes again later). The catch-up is not awaited: one silent
   * peer would hold the answer past the reply timeout of the proposer.
   */
  private async voteGate<R extends PrepareReply | AcceptReply>(slot: number, vote: () => Promise<R>): Promise<R | PrepareReply> {
    if (!this.synced) {
      // with no peer at all this sets `synced` before it returns
      void this.ensureSynced().catch((e) => this.deps.log(`[warn] log: catch-up before voting failed: ${getErrorMessage(e)}`));
    }
    if (!this.synced) {
      return { kind: 'refuse', slot, reason: 'previous-not-decided', cause: `machine ${this.name(this.deps.self.uuid)} has not caught up since it started, so it does not vote yet`, fix: 'it is fetching the log and votes in a later round; if it keeps refusing, wake or start another machine it can fetch from' };
    }
    return vote();
  }

  /**
   * A voter that lacks the previous slot fetches it from the proposer, which holds it. Not awaited: this round stays refused (a fetch can outlast the reply timeout
   * of the proposer) and a later round finds the slot here.
   */
  private catchUpIfBehind(proposer: string, reply: PrepareReply | AcceptReply): void {
    if (reply.kind === 'refuse' && reply.reason === 'previous-not-decided') {
      void this.catchUpFrom(proposer).catch((e) => this.deps.log(`[warn] log: catch-up from ${this.name(proposer)} failed: ${getErrorMessage(e)}`));
    }
  }

  private exclusive<T>(set: readonly string[], fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(() => {
      this.voterSet = set;
      return fn();
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private reply(to: string, topic: LogTopic, body: Record<string, Json>): void {
    this.send(to, topic, body, this.deps.settings().requestLifetimeSeconds).catch((e) => this.deps.log(`[warn] log: ${topic} to ${this.name(to)} was not sent: ${getErrorMessage(e)}`));
  }

  private send(to: string, topic: LogTopic, body: Record<string, Json>, lifetimeSeconds: number): Promise<void> {
    return this.deps.wire.send(to, topic, Buffer.from(JSON.stringify(body), 'utf8'), lifetimeSeconds);
  }

  // ---- request / reply over the wire ----

  private settle(rid: string, from: string, reply: unknown): void {
    const p = this.pending.get(rid);
    if (p === undefined) {
      return;
    }
    if (p.to !== from) {
      this.deps.log(`[warn] log: an answer to request ${rid} came from ${this.name(from)} but it was sent to ${this.name(p.to)}: ignored`);
      return;
    }
    this.pending.delete(rid);
    p.settle(reply);
  }

  /** Sends a request and waits for its answer; undefined when the machine does not answer in time or cannot be reached. */
  private request(to: string, topic: LogTopic, body: Record<string, Json>): Promise<unknown> {
    const rid = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        resolve(undefined);
      }, this.deps.settings().replyTimeoutMs);
      this.pending.set(rid, {
        to,
        settle: (reply) => {
          clearTimeout(timer);
          if (reply !== undefined) {
            this.sendFailure.delete(to);
          }
          resolve(reply);
        },
      });
      this.send(to, topic, { rid, ...body }, this.deps.settings().requestLifetimeSeconds).catch((e) => {
        this.deps.log(`[warn] log: ${topic} to ${this.name(to)} was not sent: ${getErrorMessage(e)}`);
        this.sendFailure.set(to, getErrorMessage(e));
        this.settle(rid, to, undefined);
      });
    });
  }

  // ---- decided slots ----

  /** Records a decided slot after the core checks (certificate against ITS reached set, index, prev chain). Out-of-order slots wait in memory and are fetched. */
  private async learn(slot: number, certificate: Certificate, value: SlotValue, fetched = false): Promise<'decided' | 'known' | 'buffered' | 'rejected'> {
    const cursor = await this.deps.stores.decided.last();
    // not learned through a decide round: the apply of this slot is a replay for the applier (AppliedCommand.catchup)
    if (fetched && slot > cursor) {
      this.fetchedSlots.add(slot);
    }
    try {
      if (slot <= cursor) {
        // `decide` is idempotent for the same value and throws loudly for another one
        await this.exclusive(certificate.reached, () => this.log.decide(slot, certificate, value));
        return 'known';
      }
      if (slot > cursor + 1) {
        if (this.future.size < FUTURE_MAX) {
          this.future.set(slot, { certificate, value });
        }
        return 'buffered';
      }
      await this.exclusive(certificate.reached, () => this.log.decide(slot, certificate, value));
      let next = slot + 1;
      for (let f = this.future.get(next); f !== undefined; f = this.future.get(next)) {
        this.future.delete(next);
        await this.exclusive(f.certificate.reached, () => this.log.decide(next, f.certificate, f.value));
        next += 1;
      }
      for (const k of this.future.keys()) if (k < next) {
        this.future.delete(k);
      }
    } catch (e) {
      this.deps.log(`[error] log: slot ${slot} was refused: ${getErrorMessage(e)}`);
      return 'rejected';
    }
    this.kickApply();
    return 'decided';
  }

  private async page(from: number): Promise<{ entries: { index: number; value: SlotValue; certificate: DecisionCertificate }[]; last: number }> {
    const { decided } = this.deps.stores;
    const last = await decided.last();
    const budget = this.deps.settings().pageBytes;
    const entries: { index: number; value: SlotValue; certificate: DecisionCertificate }[] = [];
    let bytes = 0;
    for (let i = from; i <= last; i++) {
      const e: DecidedEntry | undefined = await decided.get(i);
      if (e === undefined) {
        break;
      }
      const size = Buffer.byteLength(JSON.stringify(e));
      if (entries.length > 0 && bytes + size > budget) {
        break;
      }
      entries.push({ index: i, value: e.value, certificate: e.certificate });
      bytes += size;
    }
    return { entries, last };
  }

  // ---- catch-up ----

  /** Fetches the decided entries this machine misses from one peer, page after page. True when the peer answered. */
  private catchUpFrom(peer: string): Promise<boolean> {
    const running = this.fetching.get(peer);
    if (running !== undefined) {
      return running;
    }
    const run = (async () => {
      let answered = false;
      for (let round = 0; round < 1000; round++) {
        const from = (await this.deps.stores.decided.last()) + 1;
        const reply = (await this.request(peer, 'log-fetch', { from, attachments: ATTACHMENT_SUPPORT_LEVEL, ...this.filesDone() })) as { last?: number } | undefined;
        if (reply === undefined) {
          // the rate limit of the contacts is for successful catch-ups: after a failed one the next contact asks again
          this.lastContact.delete(peer);
          break;
        }
        answered = true;
        const after = await this.deps.stores.decided.last();
        if (after >= (reply.last as number) || after < from) {
          break;
        }
      }
      if (answered) {
        this.synced = true;
      }
      return answered;
    })().finally(() => this.fetching.delete(peer));
    this.fetching.set(peer, run);
    return run;
  }

  /** True when this machine caught up with at least one peer since it started (or has no peer at all). */
  private ensureSynced(): Promise<boolean> {
    if (this.synced) {
      return Promise.resolve(true);
    }
    if (this.syncing !== undefined) {
      return this.syncing;
    }
    const peers = this.deps.peers();
    if (peers.length === 0) {
      this.synced = true;
      return Promise.resolve(true);
    }
    this.syncing = Promise.all(peers.map((p) => this.catchUpFrom(p).catch(() => false))).then((r) => {
      if (r.some(Boolean)) {
        this.synced = true;
      }
      return this.synced;
    }).finally(() => (this.syncing = undefined));
    return this.syncing;
  }

  // ---- apply ----

  private kickApply(): void {
    if (!this.started || this.stopped) {
      return;
    }
    if (this.applying !== undefined) {
      this.applyAgain = true;
      return;
    }
    this.applying = this.applyLoop()
      .catch((e) => this.deps.log(`[error] log: the apply loop stopped: ${getErrorMessage(e)}. Fix the cause named there and restart the daemon; commands decided after this point are not applied yet`))
      .finally(() => {
        this.applying = undefined;
        if (this.applyAgain) {
          this.applyAgain = false;
          this.kickApply();
        }
      });
  }

  private async applyLoop(): Promise<void> {
    const { decided } = this.deps.stores;
    for (;;) {
      // a stopped service applies nothing more (the next one owns the stores)
      if (this.stopped) {
        return;
      }
      const index = this.applied.applied + 1;
      const entry = await decided.get(index);
      if (entry === undefined) {
        return;
      }
      const c = entry.value.command;
      const proposalId = c.proposalId;
      const catchup = index <= (await this.decidedAtStart) || this.fetchedSlots.has(index);
      this.fetchedSlots.delete(index);
      const first = await decided.findProposal(proposalId);
      let outcome: AppliedOutcome | undefined;
      if (first !== undefined && first !== index) {
        // the same command decided at an earlier slot: never run twice (the first slot's outcome stands)
        outcome = undefined;
      } else {
        const topic = String(c['topic']);
        const applier = this.appliers.get(topic);
        if (applier === undefined) {
          outcome = { index, state: 'failed', code: 'no-applier', reason: noApplierReason(topic), fix: 'install or update the tool that handles this topic on this machine (`machine cli update`); v1 does not apply this command later' };
        } else if (this.applied.started?.index === index && applier.idempotent !== true && applier.idempotentFor?.(c['args']) !== true) {
          // a previous run wrote `started` and never wrote the cursor: the effect may or may not have happened, and calling a non-idempotent applier again could do it twice
          this.deps.log(`[warn] log.apply.retry index=${index} topic=${topic}: not retried, the applier is not declared idempotent (a crash left its start record)`);
          outcome = { index, state: 'failed', code: 'outcome-unknown-after-crash', reason: `the applier of "${topic}" was started at index ${index} and the daemon stopped before it finished; it is not declared idempotent, so it was not called again: its effect may or may not have happened`, fix: 'check the state of the tool on this machine and repair it by hand if needed (the log goes on); a tool whose apply can safely run twice declares `idempotent: true` when it registers its applier' };
        } else {
          if (this.applied.started?.index === index) {
            this.deps.log(`[warn] log.apply.retry index=${index} topic=${topic}: a crash left its start record, the applier is idempotent and is called again`);
          } else {
            // persisted BEFORE the call: a crash from here on is found at the next start
            this.applied = { ...this.applied, started: { index, topic } };
            this.deps.stores.applied.write(this.applied);
          }
          try {
            const hint = await applier.apply({ index, proposalId, origin: String(c['origin']), proposer: entry.certificate.ballot.proposer, self: this.deps.self.uuid, at: entry.value.at, catchup, topic, args: c['args'] });
            if (hint === undefined) {
              outcome = { index, state: 'done' };
            } else if (hint.kind === 'done') {
              outcome = { index, state: 'done', ...(hint.note !== undefined ? { note: hint.note } : {}), ...detailOf(hint) };
            } else if (hint.kind === 'refused') {
              outcome = { index, state: 'done', kind: 'refused', reason: hint.reason, ...detailOf(hint) };
            } else if (hint.kind === 'deferred') {
              // the actor may already have settled it (a blocked queue is found while enqueuing): that record stands
              outcome = this.applied.results[proposalId] ?? { index, state: 'queued', reason: hint.reason };
            } else {
              outcome = { index, state: 'failed', kind: 'unsupported', reason: hint.reason, fix: hint.fix, ...detailOf(hint) };
            }
          } catch (e) {
            // an ApplyFailure brings its own code; any other throw is `applier-threw`
            outcome = { index, state: 'failed', reason: `the applier of "${topic}" threw: ${getErrorMessage(e)}`, fix: 'read the log of the tool on this machine; the command stays recorded as failed here and the log goes on', ...(e instanceof ApplyFailure ? detailOf(e.detail) : { code: 'applier-threw' }) };
          }
        }
      }
      // the cursor moves AFTER the applier returned, and clears the start record in the same write
      const results = outcome === undefined ? this.applied.results : this.bounded({ ...this.applied.results, [proposalId]: outcome });
      // the FIRST failed (or unsupported) apply marks this machine divergent for good; refused and done never do
      const divergentSince = this.divergence() ?? (outcome?.state === 'failed' ? { index, cause: String(outcome.reason), fix: `${String(outcome.fix)}. ${NO_RESYNC_FIX}` } : undefined);
      const next: AppliedState = { applied: index, results, ...(divergentSince !== undefined ? { divergentSince } : {}), ...(this.applied.acknowledgedThrough !== undefined ? { acknowledgedThrough: this.applied.acknowledgedThrough } : {}) };
      this.deps.stores.applied.write(next);
      this.applied = next;
      // the proposal is applied here: its record is not pending any more (the outcome answers `result`)
      if (this.proposals.delete(proposalId)) {
        this.persist();
      }
      // reported AFTER the write (a crash in between is found by `reportPending` at start); never blocks the apply loop
      // the submitter's OWN outcome goes straight to its tracker (it never sends to itself); a call nobody awaits has no record there
      if (outcome !== undefined && outcome.state !== 'queued') {
        this.tellOutcome(proposalId, String(c['origin']), entry.value.at);
      }
    }
  }

  /** Hands the stored outcome to whoever waits for it: the own awaited call, or the submitter. */
  private tellOutcome(proposalId: string, origin: string, at: number): void {
    const o = this.applied.results[proposalId];
    if (o !== undefined && origin === this.deps.self.uuid && this.deps.awaits?.read?.(proposalId) !== undefined) {
      try {
        this.deps.awaits.receiveOutcome(this.deps.self.uuid, this.outcomeBody(proposalId, o));
      } catch (e) {
        this.deps.log(`[warn] log: the own outcome of ${proposalId} was not handed to the awaited call: ${getErrorMessage(e)}`);
      }
    }
    if (this.deps.report !== undefined) {
      void this.reportOne(proposalId, origin, at).catch((e) => this.deps.log(`[warn] log: the outcome of ${proposalId} was not reported to ${this.name(origin)}: ${getErrorMessage(e)}. It is sent again at the next start or contact`));
    }
  }

  /** The end (or the block) of a deferred command, told by the actor queue. */
  async settleDeferred(proposalId: string, outcome: Omit<AppliedOutcome, 'index' | 'reported'>): Promise<void> {
    const index = await this.deps.stores.decided.findProposal(proposalId);
    const entry = index === undefined ? undefined : await this.deps.stores.decided.get(index);
    if (index === undefined || entry === undefined) {
      throw new Error(`command ${proposalId} is not in the decided log of this machine`);
    }
    const known = this.applied.results[proposalId];
    // the same block found again (each wake re-checks it) is not reported twice
    if (known?.state === outcome.state && known.reason === outcome.reason) {
      return;
    }
    // a message that failed after its apply (a lost attachment) makes this machine divergent, like a failed apply
    const divergentSince = this.divergence() ?? (outcome.state === 'failed' ? { index, cause: String(outcome.reason), fix: `${String(outcome.fix)}. ${NO_RESYNC_FIX}` } : undefined);
    this.applied = { ...this.applied, results: this.bounded({ ...this.applied.results, [proposalId]: { ...outcome, index } }), ...(divergentSince !== undefined ? { divergentSince } : {}) };
    this.deps.stores.applied.write(this.applied);
    this.tellOutcome(proposalId, String(entry.value.command['origin']), entry.value.at);
  }

  /** The `log-outcome` body of a stored outcome (what travels to the submitter, and what its own tracker is given). */
  private outcomeBody(proposalId: string, o: AppliedOutcome): ReturnType<typeof buildOutcomeBody> {
    const marker = this.divergence();
    return buildOutcomeBody({ proposalId, index: o.index, node: this.deps.self.uuid, state: o.state === 'failed' || o.state === 'blocked' ? o.state : 'done', ...(o.kind !== undefined ? { kind: o.kind } : {}), ...(o.code !== undefined ? { code: o.code } : {}), ...(o.exit !== undefined ? { exit: o.exit } : {}), ...(o.durationMs !== undefined ? { durationMs: o.durationMs } : {}), ...(o.startedAt !== undefined ? { startedAt: o.startedAt } : {}), ...(o.reason !== undefined ? { reason: o.reason } : {}), ...(o.blockedOn !== undefined ? { blockedOn: o.blockedOn } : {}), ...(o.unavailable !== undefined ? { unavailable: o.unavailable } : {}), divergent: marker !== undefined, ...(marker !== undefined ? { divergentSince: marker.index } : {}) }, { maxReasonChars: this.deps.settings().awaitMaxReasonChars });
  }

  /** Sends the stored outcome of `proposalId` to its submitter and marks it `reported`. Returns false when nothing was sent (self, already reported, in flight, too old). */
  private async reportOne(proposalId: string, origin: string, at: number): Promise<boolean> {
    const { report } = this.deps;
    const o = this.applied.results[proposalId];
    // the submitter's own outcome comes from its local apply (the origin side of the await reads it there), nothing travels
    if (report === undefined || o === undefined || o.state === 'queued' || o.reported === true || origin === this.deps.self.uuid || this.reporting.has(proposalId)) {
      return false;
    }
    const s = this.deps.settings();
    const remaining = at + s.outcomeLifetimeSeconds - this.deps.now();
    if (remaining <= 0) {
      return false;
    }
    const body = this.outcomeBody(proposalId, o);
    this.reporting.add(proposalId);
    try {
      await report.send(origin, Buffer.from(JSON.stringify(body), 'utf8'), Math.ceil(remaining));
      // read again: the apply loop may have written since
      const now = this.applied.results[proposalId];
      if (now !== undefined && now !== o) {
        // settled again while this report travelled: the newer outcome is sent too
        this.reporting.delete(proposalId);
        await this.reportOne(proposalId, origin, at);
      } else if (now !== undefined) {
        const next: AppliedState = { ...this.applied, results: { ...this.applied.results, [proposalId]: { ...now, reported: true } } };
        this.deps.stores.applied.write(next);
        this.applied = next;
      }
      return true;
    } finally {
      this.reporting.delete(proposalId);
    }
  }

  /** Sends every outcome not reported yet (all, or only those of one submitter): at start, and when that machine is back. One line says how many were too old to be worth sending. */
  private async reportPending(only?: string): Promise<void> {
    let tooOld = 0;
    for (const [proposalId, o] of Object.entries(this.applied.results)) {
      if (o.reported === true || o.state === 'queued') {
        continue;
      }
      const entry = await this.deps.stores.decided.get(o.index);
      const origin = entry === undefined ? undefined : String(entry.value.command['origin']);
      if (entry === undefined || origin === undefined || (only !== undefined && origin !== only)) {
        continue;
      }
      if (origin !== this.deps.self.uuid && entry.value.at + this.deps.settings().outcomeLifetimeSeconds <= this.deps.now()) {
        tooOld++;
        continue;
      }
      try {
        await this.reportOne(proposalId, origin, entry.value.at);
      } catch (e) {
        this.deps.log(`[warn] log: the outcome of ${proposalId} was not reported to ${this.name(origin)}: ${getErrorMessage(e)}. It is sent again at the next start or contact`);
      }
    }
    if (tooOld > 0 && only === undefined) {
      this.deps.log(`[warn] log: ${tooOld} outcome(s) older than log.outcomeLifetimeSeconds were not reported (nobody waits for them any more); result(id) still shows them here`);
    }
  }

  /** Keeps the newest `resultHistory` outcomes (highest index): the oldest are forgotten. Dedupe at apply uses the decided log, never this record. */
  private bounded(results: Record<string, AppliedOutcome>): Record<string, AppliedOutcome> {
    const max = this.deps.settings().resultHistory;
    const ids = Object.keys(results);
    if (ids.length <= max) {
      return results;
    }
    const kept = ids.sort((a, b) => results[b]!.index - results[a]!.index).slice(0, max);
    return Object.fromEntries(kept.reverse().map((id) => [id, results[id]!]));
  }

  // ---- proposer side ----

  private name(uuid: string): string {
    // A name only words a message, often in the failure handler of a promise: an unreadable network is said there, never an unhandled rejection.
    try {
      return this.deps.nameOf?.(uuid) ?? uuid;
    } catch (e) {
      return `${uuid} (name unknown: ${getErrorMessage(e)})`;
    }
  }

  /** For each missing machine that did not take the message: its own error, and the update to run there (the cause of a mixed-version network). */
  private refusedBy(missing: readonly string[]): string {
    return missing
      .filter((m) => this.sendFailure.has(m))
      .map((m) => `; ${this.name(m)} did not take the message (${this.sendFailure.get(m)}): if it runs an older build, run \`machine cli update\` on ${this.name(m)}`)
      .join('');
  }

  private transport(reached: readonly string[]): Transport {
    const ask = async <R>(to: string, topic: 'log-prepare' | 'log-accept', slot: number, local: () => Promise<R>, body: Record<string, Json>): Promise<R | undefined> => {
      let reply: unknown;
      if (to === this.deps.self.uuid) {
        reply = await this.exclusive(reached, local);
      } else {
        reply = await this.request(to, topic, { slot, reached: [...reached], ...body });
      }
      if (!isObject(reply)) {
        return undefined;
      }
      if (reply['kind'] === 'decided') {
        // someone decided this slot before: learn it (verified against ITS reached set) and tell the proposer nothing, it re-reads the log
        if (isCertificate(reply['certificate']) && isValue(reply['value'])) {
          await this.learn(slot, reply['certificate'], reply['value'], true);
        }
        return undefined;
      }
      return reply as unknown as R;
    };
    return {
      prepare: (to, msg) => ask(to, 'log-prepare', msg.slot, () => this.voter.handlePrepare(msg), { ballot: msg.ballot as unknown as Json }),
      accept: (to, msg) => ask(to, 'log-accept', msg.slot, () => this.voter.handleAccept(msg), { ballot: msg.ballot as unknown as Json, value: msg.value as unknown as Json }),
    };
  }

  private backoff(): Promise<void> {
    const s = this.deps.settings();
    return this.deps.sleep(randomizedBackoffMs({ minMs: s.backoffMinMs, maxMs: s.backoffMaxMs }, this.deps.random));
  }

  private async drive(p: Proposal): Promise<void> {
    const { decided } = this.deps.stores;
    const self = this.deps.self.uuid;
    let seenCounter = 0;
    const max = this.deps.settings().maxAttempts;
    for (let attempt = 1; attempt <= max && !this.stopped; attempt++) {
      const where = await decided.findProposal(p.id);
      if (where !== undefined) {
        p.decidedAt = where;
        this.awaitDecided(p, where);
        this.kickApply();
        return;
      }
      p.attempts += 1;
      this.persist();
      const others = await this.deps.probe();
      const reached = [self, ...others.filter((o) => o !== self)].sort();
      if (p.awaited === true) {
        this.startAwait(p, reached);
      }
      const asleep = this.deps.peers().filter((m) => !reached.includes(m));
      await Promise.all(others.map((o) => this.catchUpFrom(o).catch(() => false)));
      // the catch-up may have brought the very command (decided elsewhere while this machine was down): never propose it at a second slot
      const found = await decided.findProposal(p.id);
      if (found !== undefined) {
        p.decidedAt = found;
        this.awaitDecided(p, found);
        this.kickApply();
        return;
      }
      if (!this.synced && this.deps.peers().length > 0) {
        p.reason = `this machine is not caught up since it started: waiting for an answer of ${asleep.map((m) => this.name(m)).join(', ')}`;
        if (!(await this.ensureSynced())) {
          await this.backoff();
          continue;
        }
      }
      const slot = (await decided.last()) + 1;
      const prev = await this.log.hashBefore(slot);
      const floor = await this.log.atFloor(slot);
      const own: SlotValue = { index: slot, prev, at: Math.max(this.deps.now(), floor), command: p.command };
      p.reason = `proposing at slot ${slot} with ${reached.length} reached machine(s)${asleep.length > 0 ? `, ${asleep.map((m) => this.name(m)).join(', ')} asleep (not counted, not woken)` : ''} (round ${attempt} of ${max})`;
      // the proposer reads its voting set synchronously when a phase starts: set it right before the call
      this.proposerSet = reached;
      const prepared = await this.proposer.prepare(slot, this.transport(reached), own, { seenCounter });
      if (prepared.kind === 'nacked') {
        seenCounter = Math.max(seenCounter, prepared.highest.counter);
        p.reason = `another proposer is working on slot ${slot}: retrying after a short random wait (round ${attempt} of ${max})`;
        await this.backoff();
        continue;
      }
      if (prepared.kind === 'no-quorum') {
        p.reason = `${prepared.cause}${this.refusedBy(prepared.missing)} (round ${attempt} of ${max}): ${prepared.fix}`;
        await this.backoff();
        continue;
      }
      if (prepared.kind === 'decided') {
        continue;
      }
      if ((await decided.last()) >= slot) {
        continue;
      }
      this.proposerSet = reached;
      const accepted = await this.proposer.accept(slot, prepared.ballot, prepared.value, this.transport(reached));
      if (accepted.kind === 'decided') {
        const certificate: Certificate = { ...accepted.certificate, reached: [...reached] };
        await this.learn(slot, certificate, accepted.value);
        this.announce(slot, certificate, accepted.value);
        continue;
      }
      if (accepted.kind === 'nacked') {
        seenCounter = Math.max(seenCounter, accepted.highest.counter);
      }
      p.reason = accepted.kind === 'nacked' ? `another proposer is working on slot ${slot}: retrying after a short random wait (round ${attempt} of ${max})` : `${accepted.cause}${this.refusedBy(accepted.missing)} (round ${attempt} of ${max}): ${accepted.fix}`;
      await this.backoff();
    }
    if (!this.stopped) {
      p.failed = {
        cause: `the command was not decided after ${max} rounds; last state: ${p.reason}`,
        fix: 'check that the other machines run the same build and are reachable (`machine list`), their clocks agree (log.skewBoundSeconds), then submit again; raise log.maxAttempts in log-settings.json if the network is only slow',
      };
    }
  }

  /**
   * Sends the decision to R first, then to the other peers (one may be awake and only too slow for the probe). Best effort, not awaited, never a wake, nothing queued:
   * a machine that misses it catches up with log-fetch.
   */
  private announce(slot: number, certificate: Certificate, value: SlotValue): void {
    const body = { slot, certificate: certificate as unknown as Json, value: value as unknown as Json };
    for (const to of new Set([...certificate.reached, ...this.deps.peers()])) {
      if (to === this.deps.self.uuid) {
        continue;
      }
      // outside R a failure is the normal case of a machine that is off: said, but not as a warning
      const level = certificate.reached.includes(to) ? '[warn]' : '[info]';
      this.send(to, 'log-decide', body, this.deps.settings().requestLifetimeSeconds).catch((e) => this.deps.log(`${level} log: the decision of slot ${slot} was not sent to ${this.name(to)}: ${getErrorMessage(e)}`));
    }
  }
}

export function createLogService(deps: LogServiceDeps): LogNode {
  return new LogNode(deps);
}

