import { randomUUID } from 'node:crypto';
import {
  OrderedLog,
  Proposer,
  Voter,

  randomizedBackoffMs,
  TOPIC_PATTERN,
  type AcceptReply,
  type Ballot,
  type CounterStore,
  type DecidedEntry,
  type DecidedStore,
  type DecisionCertificate,
  type Json,
  type PrepareReply,
  type SlotValue,
  type Transport,
  type VoterStore,
} from '@wadeck-app/machine-core';
import type { LogSettings } from './logSettings.js';
import type { AppliedOutcome, AppliedState, AppliedStore } from './logStores.js';

// The ordered log of this machine (daemon side, v1 happy path): Paxos per slot over the app-message wire, on top of the machine-core block 6 (voter, proposer,
// certificates, ordered log). Quorum = strictly more than half of the machines REACHED by a fresh probe when a proposal starts (the reached set R, carried by the
// prepare/accept messages and stored with the certificate); sleepers are neither counted nor woken. Several proposers at once are normal: ballots, nacks, a randomized
// backoff, adoption of an already accepted value; a proposer that loses a slot to another value proposes its command again at the next slot (same proposalId).
// NOT built (v1): crash/in-doubt handling, membership, compaction, forks, orphan-slot recovery beyond catch-up, command signatures, partitions (two disjoint reached
// sets can decide two values for one slot: the user accepted this, D-LOG-10/11).

export interface AppliedCommand {
  index: number;
  proposalId: string;
  origin: string;
  self: string;
  at: number;
  topic: string;
  args: unknown;
}
/** Called exactly once per decided command, in index order, only after the decision. A crash between the call and the persisted cursor calls it again (v1 accepted). */
export interface LogApplier {
  apply(cmd: AppliedCommand): void | Promise<void>;
}
export type LogResult = { state: 'pending' | 'done' | 'failed'; reason?: string; fix?: string; index?: number };
export interface LogService {
  /** Returns the proposalId when the proposal is queued/started. */
  submit(cmd: { topic: string; args: unknown }): Promise<{ id: string }>;
  /** done when decided AND applied here; pending with the reason; failed with the cause and the fix. */
  result(id: string): LogResult;
  registerApplier(topic: string, applier: LogApplier): void;
}

export const LOG_TOPICS = ['log-prepare', 'log-promise', 'log-accept', 'log-accepted', 'log-decide', 'log-fetch', 'log-entries'] as const;
export type LogTopic = (typeof LOG_TOPICS)[number];

/** The genesis anchor: the same constant on every machine (`prev` of slot 1 is its hash, `at` floor 0). */
export const LOG_GENESIS = { hash: 'machine-ordered-log-genesis-v1', at: 0 };

export interface LogWire {
  /** Sends one app-message to a registered machine. Resolves when it is acknowledged OR left in the outbox; rejects only for what must be fixed. */
  send(to: string, topic: LogTopic, payload: Uint8Array, lifetimeSeconds: number): Promise<void>;
}

export interface LogServiceDeps {
  self: { uuid: string; privateKeyPkcs8: Uint8Array };
  stores: { voter: VoterStore; counter: CounterStore; decided: DecidedStore; applied: AppliedStore };
  wire: LogWire;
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
  decidedAt?: number;
}
interface Pending {
  to: string;
  settle: (reply: unknown) => void;
}

const FUTURE_MAX = 256;
const REPLY_KINDS_PREPARE = ['promise', 'nack', 'decided', 'refuse'];
const REPLY_KINDS_ACCEPT = ['accepted', 'nack', 'decided', 'refuse'];

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function decode(topic: string, bytes: Uint8Array): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw new Error(`log message "${topic}" is not valid JSON: the sender runs an incompatible build; update it with \`machine cli update\``);
  }
  if (!isObject(raw)) throw new Error(`log message "${topic}" is not an object: the sender runs an incompatible build; update it with \`machine cli update\``);
  return raw;
}
const need = (cond: boolean, topic: string, what: string): void => {
  if (!cond) throw new Error(`log message "${topic}" is malformed (${what}): the sender runs an incompatible build; update it with \`machine cli update\``);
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
  private readonly fetching = new Map<string, Promise<boolean>>();
  private readonly lastContact = new Map<string, number>();
  private applied: AppliedState;
  private synced = false;
  private started = false;
  private stopped = false;
  private applying: Promise<void> | undefined;
  private applyAgain = false;
  private syncing: Promise<boolean> | undefined;

  constructor(private readonly deps: LogServiceDeps) {
    const { stores } = deps;
    this.applied = stores.applied.read();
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
        if (typeof c['topic'] !== 'string' || !TOPIC_PATTERN.test(c['topic'])) return { ok: false, cause: `the command topic ${JSON.stringify(c['topic'])} is not a valid topic`, fix: 'the submitting tool must name a topic matching ' + String(TOPIC_PATTERN) };
        if (typeof c['origin'] !== 'string' || deps.resolveKey(c['origin']) === undefined) return { ok: false, cause: `the command origin ${JSON.stringify(c['origin'])} is not a machine registered here`, fix: 'the origin must be an enrolled machine: check the admin documents of this machine (`machine list`)' };
        return { ok: true };
      },
    });
    this.proposer = new Proposer({ self: deps.self.uuid, counterStore: stores.counter, votingSetFor: () => this.proposerSet, resolveKey: deps.resolveKey });
  }

  // ---- public interface ----

  registerApplier(topic: string, applier: LogApplier): void {
    if (!TOPIC_PATTERN.test(topic)) throw new Error(`log applier: topic "${topic}" must match ${String(TOPIC_PATTERN)}`);
    if (this.appliers.has(topic)) throw new Error(`log applier: the topic "${topic}" already has an applier: a topic has exactly one, change the code that registers the second one`);
    this.appliers.set(topic, applier);
  }

  async submit(cmd: { topic: string; args: unknown }): Promise<{ id: string }> {
    if (typeof cmd?.topic !== 'string' || !TOPIC_PATTERN.test(cmd.topic)) throw new Error(`log submit: topic ${JSON.stringify(cmd?.topic)} must match ${String(TOPIC_PATTERN)}: give the topic of the registered applier`);
    let size: number;
    try {
      size = Buffer.byteLength(JSON.stringify(cmd.args ?? null));
    } catch (e) {
      throw new Error(`log submit: the arguments of "${cmd.topic}" are not JSON (${errText(e)}): pass plain JSON values`);
    }
    const max = this.deps.settings().maxCommandBytes;
    if (size > max) throw new Error(`log submit: the arguments of "${cmd.topic}" are ${size} bytes, the limit is ${max} (log.maxCommandBytes, and the 16 KiB message limit): send a reference (an id) and keep the data outside the log`);
    const id = randomUUID();
    const command = { proposalId: id, topic: cmd.topic, args: (cmd.args ?? null) as Json, origin: this.deps.self.uuid };
    const proposal: Proposal = { id, command, reason: 'queued' };
    this.proposals.set(id, proposal);
    void this.drive(proposal).catch((e) => {
      proposal.failed = { cause: `the proposal stopped on an internal error: ${errText(e)}`, fix: 'read the daemon log of this machine; fix the cause named there, then submit the command again (nothing was applied)' };
      this.deps.log(`[warn] log: proposal ${id} stopped: ${errText(e)}`);
    });
    return { id };
  }

  result(id: string): LogResult {
    const done = this.applied.results[id];
    if (done !== undefined) {
      if (done.state === 'failed') return { state: 'failed', index: done.index, ...(done.reason !== undefined ? { reason: done.reason } : {}), ...(done.fix !== undefined ? { fix: done.fix } : {}) };
      return { state: 'done', index: done.index };
    }
    const p = this.proposals.get(id);
    if (p === undefined) return { state: 'failed', reason: `no command ${id} is known on this machine (it was not submitted here, or the daemon restarted before it was decided: v1 does not keep queued proposals)`, fix: 'submit the command again; it is applied at most once per proposalId' };
    if (p.failed !== undefined) return { state: 'failed', reason: p.failed.cause, fix: p.failed.fix };
    return { state: 'pending', reason: p.decidedAt !== undefined ? `decided at slot ${p.decidedAt}, applying here` : p.reason, ...(p.decidedAt !== undefined ? { index: p.decidedAt } : {}) };
  }

  /** Starts the apply loop (the appliers are registered by now) and the first catch-up. */
  start(): void {
    this.started = true;
    this.stopped = false;
    this.kickApply();
    void this.ensureSynced().catch((e) => this.deps.log(`[warn] log: catch-up at start failed: ${errText(e)}`));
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
    if (!this.started || this.stopped || uuid === this.deps.self.uuid) return;
    const now = Date.now();
    const last = this.lastContact.get(uuid);
    if (last !== undefined && now - last < this.deps.settings().catchUpMinIntervalMs) return;
    this.lastContact.set(uuid, now);
    void this.catchUpFrom(uuid).catch((e) => this.deps.log(`[warn] log: catch-up from ${this.name(uuid)} failed: ${errText(e)}`));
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
        return;
      }
      case 'log-accept': {
        need(typeof m['rid'] === 'string' && wholeSlot(m['slot']) && isBallot(m['ballot']) && isReached(m['reached']) && isValue(m['value']), topic, 'expected { rid, slot, ballot, reached, value }');
        need((m['ballot'] as Ballot).proposer === origin, topic, `the ballot names ${String((m['ballot'] as Ballot).proposer)} but the sender is ${origin}`);
        const reply = await this.voteGate(m['slot'] as number, () => this.exclusive(m['reached'] as string[], () => this.voter.handleAccept({ slot: m['slot'] as number, ballot: m['ballot'] as Ballot, value: m['value'] as SlotValue })));
        this.reply(origin, 'log-accepted', { rid: m['rid'] as string, reply: reply as unknown as Json });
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
        if (outcome === 'buffered') void this.catchUpFrom(origin).catch((e) => this.deps.log(`[warn] log: catch-up from ${this.name(origin)} failed: ${errText(e)}`));
        return;
      }
      case 'log-fetch': {
        need(typeof m['rid'] === 'string' && wholeSlot(m['from']), topic, 'expected { rid, from }');
        const { entries, last } = await this.page(m['from'] as number);
        this.reply(origin, 'log-entries', { rid: m['rid'] as string, last, entries: entries as unknown as Json });
        return;
      }
      case 'log-entries': {
        need(typeof m['rid'] === 'string' && Number.isSafeInteger(m['last']) && Array.isArray(m['entries']), topic, 'expected { rid, last, entries[] }');
        for (const raw of m['entries'] as unknown[]) {
          const e = raw as Record<string, unknown>;
          need(isObject(e) && wholeSlot(e['index']) && isCertificate(e['certificate']) && isValue(e['value']), topic, 'an entry is not { index, value, certificate }');
          await this.learn(e['index'] as number, e['certificate'] as Certificate, e['value'] as SlotValue);
        }
        this.settle(m['rid'] as string, origin, m);
        return;
      }
      default:
        throw new Error(`log: unknown topic "${topic}"`);
    }
  }

  // ---- voter side ----

  /** A machine that has not caught up since it started does not vote (the answer says why, the proposer proposes again later). */
  private async voteGate<R extends PrepareReply | AcceptReply>(slot: number, vote: () => Promise<R>): Promise<R | PrepareReply> {
    if (!this.synced && !(await this.ensureSynced())) {
      return { kind: 'refuse', slot, reason: 'previous-not-decided', cause: `machine ${this.name(this.deps.self.uuid)} has not caught up since it started and could not reach any other machine, so it does not vote`, fix: 'wait until another machine is reachable: this machine then fetches the log and votes' };
    }
    return vote();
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
    this.send(to, topic, body, this.deps.settings().requestLifetimeSeconds).catch((e) => this.deps.log(`[warn] log: ${topic} to ${this.name(to)} was not sent: ${errText(e)}`));
  }

  private send(to: string, topic: LogTopic, body: Record<string, Json>, lifetimeSeconds: number): Promise<void> {
    return this.deps.wire.send(to, topic, Buffer.from(JSON.stringify(body), 'utf8'), lifetimeSeconds);
  }

  // ---- request / reply over the wire ----

  private settle(rid: string, from: string, reply: unknown): void {
    const p = this.pending.get(rid);
    if (p === undefined) return;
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
          resolve(reply);
        },
      });
      this.send(to, topic, { rid, ...body }, this.deps.settings().requestLifetimeSeconds).catch((e) => {
        this.deps.log(`[warn] log: ${topic} to ${this.name(to)} was not sent: ${errText(e)}`);
        this.settle(rid, to, undefined);
      });
    });
  }

  // ---- decided slots ----

  /** Records a decided slot after the core checks (certificate against ITS reached set, index, prev chain). Out-of-order slots wait in memory and are fetched. */
  private async learn(slot: number, certificate: Certificate, value: SlotValue): Promise<'decided' | 'known' | 'buffered' | 'rejected'> {
    const cursor = await this.deps.stores.decided.last();
    try {
      if (slot <= cursor) {
        // `decide` is idempotent for the same value and throws loudly for another one
        await this.exclusive(certificate.reached, () => this.log.decide(slot, certificate, value));
        return 'known';
      }
      if (slot > cursor + 1) {
        if (this.future.size < FUTURE_MAX) this.future.set(slot, { certificate, value });
        return 'buffered';
      }
      await this.exclusive(certificate.reached, () => this.log.decide(slot, certificate, value));
      let next = slot + 1;
      for (let f = this.future.get(next); f !== undefined; f = this.future.get(next)) {
        this.future.delete(next);
        await this.exclusive(f.certificate.reached, () => this.log.decide(next, f.certificate, f.value));
        next += 1;
      }
      for (const k of this.future.keys()) if (k < next) this.future.delete(k);
    } catch (e) {
      this.deps.log(`[error] log: slot ${slot} was refused: ${errText(e)}`);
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
      if (e === undefined) break;
      const size = Buffer.byteLength(JSON.stringify(e));
      if (entries.length > 0 && bytes + size > budget) break;
      entries.push({ index: i, value: e.value, certificate: e.certificate });
      bytes += size;
    }
    return { entries, last };
  }

  // ---- catch-up ----

  /** Fetches the decided entries this machine misses from one peer, page after page. True when the peer answered. */
  private catchUpFrom(peer: string): Promise<boolean> {
    const running = this.fetching.get(peer);
    if (running !== undefined) return running;
    const run = (async () => {
      let answered = false;
      for (let round = 0; round < 1000; round++) {
        const from = (await this.deps.stores.decided.last()) + 1;
        const reply = (await this.request(peer, 'log-fetch', { from })) as { last?: number } | undefined;
        if (reply === undefined) break;
        answered = true;
        const after = await this.deps.stores.decided.last();
        if (after >= (reply.last as number) || after < from) break;
      }
      if (answered) this.synced = true;
      return answered;
    })().finally(() => this.fetching.delete(peer));
    this.fetching.set(peer, run);
    return run;
  }

  /** True when this machine caught up with at least one peer since it started (or has no peer at all). */
  private ensureSynced(): Promise<boolean> {
    if (this.synced) return Promise.resolve(true);
    if (this.syncing !== undefined) return this.syncing;
    const peers = this.deps.peers();
    if (peers.length === 0) {
      this.synced = true;
      return Promise.resolve(true);
    }
    this.syncing = Promise.all(peers.map((p) => this.catchUpFrom(p).catch(() => false))).then((r) => {
      if (r.some(Boolean)) this.synced = true;
      return this.synced;
    }).finally(() => (this.syncing = undefined));
    return this.syncing;
  }

  // ---- apply ----

  private kickApply(): void {
    if (!this.started) return;
    if (this.applying !== undefined) {
      this.applyAgain = true;
      return;
    }
    this.applying = this.applyLoop()
      .catch((e) => this.deps.log(`[error] log: the apply loop stopped: ${errText(e)}. Fix the cause named there and restart the daemon; commands decided after this point are not applied yet`))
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
      const index = this.applied.applied + 1;
      const entry = await decided.get(index);
      if (entry === undefined) return;
      const c = entry.value.command;
      const proposalId = c.proposalId;
      const first = await decided.findProposal(proposalId);
      let outcome: AppliedOutcome | undefined;
      if (first !== undefined && first !== index) {
        // the same command decided at an earlier slot: never run twice (the first slot's outcome stands)
        outcome = undefined;
      } else {
        const topic = String(c['topic']);
        const applier = this.appliers.get(topic);
        if (applier === undefined) {
          outcome = { index, state: 'failed', reason: `no applier is registered on this machine for the topic "${topic}"`, fix: 'install or update the tool that handles this topic on this machine (`machine cli update`); v1 does not apply this command later' };
        } else {
          try {
            await applier.apply({ index, proposalId, origin: String(c['origin']), self: this.deps.self.uuid, at: entry.value.at, topic, args: c['args'] });
            outcome = { index, state: 'done' };
          } catch (e) {
            outcome = { index, state: 'failed', reason: `the applier of "${topic}" threw: ${errText(e)}`, fix: 'read the log of the tool on this machine; the command stays recorded as failed here and the log goes on' };
          }
        }
      }
      // the cursor is persisted AFTER the applier returned (a crash between the two calls it again: v1 accepted)
      const next: AppliedState = { applied: index, results: outcome === undefined ? this.applied.results : { ...this.applied.results, [proposalId]: outcome } };
      this.deps.stores.applied.write(next);
      this.applied = next;
    }
  }

  // ---- proposer side ----

  private name(uuid: string): string {
    return this.deps.nameOf?.(uuid) ?? uuid;
  }

  private transport(reached: readonly string[]): Transport {
    const ask = async <R>(to: string, topic: 'log-prepare' | 'log-accept', slot: number, local: () => Promise<R>, body: Record<string, Json>): Promise<R | undefined> => {
      let reply: unknown;
      if (to === this.deps.self.uuid) reply = await this.exclusive(reached, local);
      else reply = await this.request(to, topic, { slot, reached: [...reached], ...body });
      if (!isObject(reply)) return undefined;
      if (reply['kind'] === 'decided') {
        // someone decided this slot before: learn it (verified against ITS reached set) and tell the proposer nothing, it re-reads the log
        if (isCertificate(reply['certificate']) && isValue(reply['value'])) await this.learn(slot, reply['certificate'], reply['value']);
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
        this.kickApply();
        return;
      }
      const others = await this.deps.probe();
      const reached = [self, ...others.filter((o) => o !== self)].sort();
      const asleep = this.deps.peers().filter((m) => !reached.includes(m));
      await Promise.all(others.map((o) => this.catchUpFrom(o).catch(() => false)));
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
        p.reason = `${prepared.cause} (round ${attempt} of ${max}): ${prepared.fix}`;
        await this.backoff();
        continue;
      }
      if (prepared.kind === 'decided') continue;
      if ((await decided.last()) >= slot) continue;
      this.proposerSet = reached;
      const accepted = await this.proposer.accept(slot, prepared.ballot, prepared.value, this.transport(reached));
      if (accepted.kind === 'decided') {
        const certificate: Certificate = { ...accepted.certificate, reached: [...reached] };
        await this.learn(slot, certificate, accepted.value);
        this.announce(slot, certificate, accepted.value);
        continue;
      }
      if (accepted.kind === 'nacked') seenCounter = Math.max(seenCounter, accepted.highest.counter);
      p.reason = accepted.kind === 'nacked' ? `another proposer is working on slot ${slot}: retrying after a short random wait (round ${attempt} of ${max})` : `${accepted.cause} (round ${attempt} of ${max}): ${accepted.fix}`;
      await this.backoff();
    }
    if (!this.stopped) {
      p.failed = {
        cause: `the command was not decided after ${max} rounds; last state: ${p.reason}`,
        fix: 'check that the other machines run the same build and are reachable (`machine list`), their clocks agree (log.skewBoundSeconds), then submit again; raise log.maxAttempts in log-settings.json if the network is only slow',
      };
    }
  }

  /** Tells every other machine, reached or not: a sleeper gets it from the outbox when it wakes, and catches up anyway. */
  private announce(slot: number, certificate: Certificate, value: SlotValue): void {
    const body = { slot, certificate: certificate as unknown as Json, value: value as unknown as Json };
    for (const to of this.deps.peers()) {
      this.send(to, 'log-decide', body, this.deps.settings().decideLifetimeSeconds).catch((e) => this.deps.log(`[warn] log: the decision of slot ${slot} was not sent to ${this.name(to)}: ${errText(e)}`));
    }
  }
}

export function createLogService(deps: LogServiceDeps): LogNode {
  return new LogNode(deps);
}

