import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSigningKeyPair, keyId, signMessageRights, type Json, type MessageRightsBody, type SigningKeyPair } from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { makeAppMessageDeps, type AppMessageDeps } from '../appMessageDeps.js';
import { AppMessageHandlers, taskInboxHandler, type ReceivedAppMessage } from '../appMessageHandlers.js';
import { AppMessageOutboxStore } from '../appMessageOutbox.js';
import { flushAppMessageOutbox, sendAppMessage, type AppMessageSendResult, type AppMessageSenderDeps, type SendAppMessageInput } from '../appMessageSend.js';
import { installMessageRights } from '../messageRightsStore.js';
import { startPeerListener } from '../peerService.js';

// S1 of MACH-262: N REAL peer services in one process (mutual TLS, real Ed25519 keys and signatures, real files per node), each behind controllable links.
// What is real: the TLS session, the frames, the signatures, the dedupe/outbox/inbox files, the sender and the receiver code of machine-cli.
// What is simulated (and said): time (a clock the scenario advances, plus a per-node skew), the link controls (they act on the PEER SESSION, not on raw TCP:
// a partition throws at connect instead of waiting for a TCP timeout), and "asleep" (the node stops listening; a process suspension is not modelled).
// The daemon is NOT in the loop: nothing here calls `flushAppMessageOutbox` by itself, the scenario does, as `machine outbox flush` does.

export const SIM_T0 = 1_800_000_000;
/** Where every temp file of the simulation lives: <repo>/.claude/tmp/sim (user rule: nothing outside it). */
export const SIM_TMP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '.claude', 'tmp', 'sim');

/** A failed expectation of a scenario: the run stops and the exit code is not 0. */
export class SimFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SimFailure';
  }
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new SimFailure(message);
  }
}

/** mulberry32: small, seeded, the same on every machine. */
export function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Returned by an answer hook: the answer was read by the sender's session and then lost (the receiver did its work). */
export const DROP = Symbol('drop');

export interface LinkContext {
  from: SimNode;
  to: SimNode;
  net: SimNet;
}
/** The frames to really send for one frame: `[]` drops it, two entries replay it. */
export type RequestHook = (frame: unknown, ctx: LinkContext) => unknown[];
/** The answer the sender gets: the same one, a forged one, or `DROP`. */
export type AnswerHook = (answer: unknown, ctx: LinkContext) => unknown;

export interface LinkState {
  partitioned: boolean;
  /** One hop, in real AND simulated milliseconds (paid at connect and on every answer). */
  delayMs: number;
  onRequest?: RequestHook;
  onAnswer?: AnswerHook;
}

export interface NetStats {
  connectAttempts: number;
  /** Attempts that never reached a listener (asleep, partition). */
  connectRefused: number;
  framesOut: number;
  framesIn: number;
  requestsDropped: number;
  answersDropped: number;
}

export type HandlerMode = 'ok' | 'hang' | 'throw';
export type SimSession = Pick<PeerSession, 'send' | 'next' | 'close'>;

export interface SimNetOptions {
  seed: number;
  /** 3 to 8. */
  size: number;
  /** Real milliseconds a sender waits for an answer (default 3000: only a handler that hangs costs it; dropped frames are reported at once). */
  answerTimeoutMs?: number;
}

export class SimNode {
  readonly keys: SigningKeyPair;
  readonly dir: string;
  readonly uuid: string;
  readonly name: string;
  /** Seconds this node's clock is ahead (+) or behind (-) the simulated one. */
  skewSeconds = 0;
  handlerMode: HandlerMode = 'ok';
  /** Every handler invocation on this node (also the ones that hang or throw). */
  readonly seen: ReceivedAppMessage[] = [];
  /** Receiver audit lines (peer service) and sender audit lines (outbox). Never hold payload (hard rule 8). */
  readonly audit: Array<Record<string, Json>> = [];
  readonly outboxAudit: Array<Record<string, Json>> = [];
  rightsSerial = 0;
  private handlers: AppMessageHandlers | undefined;
  private appDeps: AppMessageDeps | undefined;
  private listener: Awaited<ReturnType<typeof startPeerListener>> | undefined;
  private outboxStore: AppMessageOutboxStore | undefined;

  constructor(
    readonly net: SimNet,
    readonly index: number,
    uuid: string,
  ) {
    this.uuid = uuid;
    this.name = `n${index}`;
    this.keys = generateSigningKeyPair();
    this.dir = join(net.root, this.name);
    mkdirSync(this.dir, { recursive: true });
  }

  /** Epoch seconds on this node's clock. */
  now(): number {
    return this.net.nowSec() + this.skewSeconds;
  }

  get listening(): boolean {
    return this.listener !== undefined;
  }

  get port(): number {
    if (this.listener === undefined) {
      throw new SimFailure(`${this.name} is not listening (asleep or killed): call wake() first`);
    }
    return this.listener.port;
  }

  get outbox(): AppMessageOutboxStore {
    this.outboxStore ??= new AppMessageOutboxStore(join(this.dir, 'app-message-outbox.json'), { now: () => this.now(), audit: { write: (e) => void this.outboxAudit.push(e) } });
    return this.outboxStore;
  }

  /** Listens (a fresh port each time). Throws when already listening. */
  async wake(): Promise<void> {
    if (this.listener !== undefined) {
      throw new SimFailure(`${this.name} already listens: wake() is for a node that sleeps or was killed`);
    }
    if (this.handlers === undefined || this.appDeps === undefined) {
      const handlers = new AppMessageHandlers();
      handlers.register('task', async (m) => {
        this.seen.push(m);
        if (this.handlerMode === 'hang') {
          await new Promise<void>(() => undefined);
        }
        if (this.handlerMode === 'throw') {
          throw new Error('sim: handler failure');
        }
        await taskInboxHandler(this.dir, () => this.now())(m);
      });
      this.handlers = handlers;
      this.appDeps = makeAppMessageDeps({
        configDir: this.dir,
        now: () => this.now(),
        adminPublicKey: () => this.net.admin.publicKey,
        directory: { find: (uuid) => this.net.byUuid(uuid)?.identityRecord() },
        handlers,
        nameOf: (uuid) => this.net.byUuid(uuid)?.name ?? uuid,
      });
    }
    this.listener = await startPeerListener(
      {
        self: { uuid: this.uuid, name: this.name, createdAt: '', identity: this.keys },
        directory: {
          lookup: (key) => {
            const peer = this.net.nodes.find((n) => n !== this && n.keys.publicKey === key);
            return peer === undefined ? undefined : { peerId: peer.uuid, name: peer.name, pairSecret: this.net.pairSecret(this, peer) };
          },
        },
        policy: () => undefined,
        usage: { count: () => 0, record: () => undefined },
        audit: { write: (e) => void this.audit.push(e) },
        now: () => this.now(),
        appMessages: this.appDeps,
        onProblem: (text) => void this.audit.push({ event: 'problem', text }),
      },
      { host: '127.0.0.1', port: 0 },
    );
  }

  /** Stops listening; the process, its memory (in-flight ids) and its files stay: a machine that went to sleep. */
  async sleep(): Promise<void> {
    if (this.listener === undefined) {
      throw new SimFailure(`${this.name} does not listen: sleep() is for a node that is awake`);
    }
    const l = this.listener;
    this.listener = undefined;
    await l.close();
  }

  /** Stops listening AND forgets the memory (handlers, in-flight ids): only the files survive. `wake()` is then a restart of the daemon. */
  async kill(): Promise<void> {
    if (this.listener !== undefined) {
      await this.sleep();
    }
    this.handlers = undefined;
    this.appDeps = undefined;
    this.outboxStore = undefined;
    this.handlerMode = 'ok';
  }

  identityRecord(): { identityPublicKey: string } {
    return { identityPublicKey: this.keys.publicKey };
  }

  /** The sender side of this node, wired exactly as the CLI wires it, over the controllable links. */
  senderDeps(over: Partial<AppMessageSenderDeps> = {}): AppMessageSenderDeps {
    return {
      self: { uuid: this.uuid, privateKeyPkcs8: this.keys.privateKeyPkcs8 },
      outbox: this.outbox,
      now: () => this.now(),
      peer: (uuid) => {
        const p = this.net.byUuid(uuid);
        return p === undefined || p === this ? undefined : { name: p.name, identityPublicKey: p.keys.publicKey };
      },
      connect: (uuid) => this.net.connect(this, uuid),
      timeoutMs: this.net.answerTimeoutMs,
      ...over,
    };
  }

  /** `machine send`. The id is deterministic for a given seed when `idempotencyKey` is given; otherwise `sim-<seed>-<n>`. */
  async send(to: SimNode, payload: Uint8Array, input: Partial<SendAppMessageInput> = {}): Promise<AppMessageSendResult> {
    const result = await sendAppMessage(this.senderDeps(), { to: to.uuid, topic: 'task', payload, idempotencyKey: `sim-${this.net.seed}-${this.net.nextSerial()}`, ...input });
    this.net.track(this, result.id);
    return result;
  }

  /** `machine outbox flush`. */
  async flush(over: Partial<AppMessageSenderDeps> = {}): Promise<AppMessageSendResult[]> {
    return flushAppMessageOutbox(this.senderDeps(over));
  }

  /** A raw session from THIS node to another, through the same link (hooks and delay included): for hostile scenarios that build their own frames. */
  connectTo(to: SimNode): Promise<SimSession> {
    return this.net.connect(this, to.uuid);
  }
}

export class SimNet {
  readonly nodes: SimNode[] = [];
  readonly admin: SigningKeyPair = generateSigningKeyPair();
  readonly root: string;
  readonly seed: number;
  readonly answerTimeoutMs: number;
  readonly stats: NetStats = { connectAttempts: 0, connectRefused: 0, framesOut: 0, framesIn: 0, requestsDropped: 0, answersDropped: 0 };
  readonly rng: () => number;
  private simMs = 0;
  private serial = 0;
  private readonly links = new Map<string, LinkState>();
  private readonly tracked: Array<{ from: SimNode; id: string }> = [];
  private readonly open = new Set<SimSession>();

  private constructor(options: SimNetOptions) {
    this.seed = options.seed;
    this.answerTimeoutMs = options.answerTimeoutMs ?? 3000;
    this.rng = seededRng(options.seed);
    mkdirSync(SIM_TMP_ROOT, { recursive: true });
    this.root = mkdtempSync(join(SIM_TMP_ROOT, `s${options.seed}-`));
  }

  static async create(options: SimNetOptions): Promise<SimNet> {
    if (!Number.isInteger(options.size) || options.size < 3 || options.size > 8) {
      throw new SimFailure(`SimNet size must be 3 to 8 (the machine is a desktop: keep it light), got ${options.size}`);
    }
    const net = new SimNet(options);
    try {
      for (let i = 0; i < options.size; i++) net.nodes.push(new SimNode(net, i, net.uuid()));
      net.allowAll(['task']);
      for (const n of net.nodes) await n.wake();
    } catch (e) {
      await net.close();
      throw e;
    }
    return net;
  }

  /** A v4 uuid drawn from the seeded generator. */
  private uuid(): string {
    const h = createHash('sha256').update(`sim-uuid:${this.seed}:${this.nodes.length}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16] ?? '0', 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
  }

  byUuid(uuid: string): SimNode | undefined {
    return this.nodes.find((n) => n.uuid === uuid);
  }

  /** One secret per pair of machines (the same from both sides). */
  pairSecret(a: SimNode, b: SimNode): Buffer {
    const [x, y] = a.index < b.index ? [a, b] : [b, a];
    return createHash('sha256').update(`sim-pair:${this.seed}:${x.index}:${y.index}`).digest();
  }

  // ---- time ----

  /** Epoch seconds of the simulated clock (no node skew). */
  nowSec(): number {
    return SIM_T0 + Math.floor(this.simMs / 1000);
  }

  advance(seconds: number): void {
    this.simMs += seconds * 1000;
  }

  /** Runs `fn` and says how long it took: real milliseconds, and simulated milliseconds (the clock moved by link delays and `advance` inside it). */
  async measure<T>(fn: () => Promise<T>): Promise<{ value: T; realMs: number; simMs: number }> {
    const sim0 = this.simMs;
    const t0 = performance.now();
    const value = await fn();
    return { value, realMs: Math.round(performance.now() - t0), simMs: this.simMs - sim0 };
  }

  nextSerial(): number {
    return ++this.serial;
  }

  // ---- rights ----

  /** Every machine may send the given topics to every other one (admin-signed manifest, installed on each receiver). */
  allowAll(topics: string[]): void {
    for (const receiver of this.nodes) this.setRights(receiver, this.nodes.filter((o) => o !== receiver).map((o) => ({ origin: o.uuid, topics })));
  }

  setRights(receiver: SimNode, allowed: Array<{ origin: string; topics: string[] }>): void {
    receiver.rightsSerial++;
    const body: MessageRightsBody = {
      v: 1,
      adminKeyId: keyId(this.admin.publicKey),
      serial: receiver.rightsSerial,
      issuedAt: SIM_T0,
      rights: allowed.map((a) => ({ receiver: receiver.uuid, origin: a.origin, topics: a.topics })).sort((x, y) => (x.origin < y.origin ? -1 : 1)),
    };
    installMessageRights(receiver.dir, signMessageRights(body, this.admin.privateKeyPkcs8), this.admin.publicKey);
  }

  // ---- links ----

  link(from: SimNode, to: SimNode): LinkState {
    const key = `${from.index}>${to.index}`;
    let l = this.links.get(key);
    if (l === undefined) {
      l = { partitioned: false, delayMs: 0 };
      this.links.set(key, l);
    }
    return l;
  }

  partition(a: SimNode, b: SimNode): void {
    this.link(a, b).partitioned = true;
    this.link(b, a).partitioned = true;
  }

  heal(a: SimNode, b: SimNode): void {
    this.link(a, b).partitioned = false;
    this.link(b, a).partitioned = false;
  }

  /** Both directions: one hop costs `ms` real and simulated milliseconds. */
  slow(a: SimNode, b: SimNode, ms: number): void {
    this.link(a, b).delayMs = ms;
    this.link(b, a).delayMs = ms;
  }

  /** Both directions of every link: each frame (request or answer) is lost with probability `p`, drawn from the seeded generator. */
  lossy(p: number): void {
    for (const a of this.nodes) {
      for (const b of this.nodes) {
        if (a === b) {
          continue;
        }
        const l = this.link(a, b);
        l.onRequest = (f) => (this.rng() < p ? [] : [f]);
        l.onAnswer = (ans) => (this.rng() < p ? DROP : ans);
      }
    }
  }

  clearHooks(): void {
    for (const l of this.links.values()) {
      delete l.onRequest;
      delete l.onAnswer;
    }
  }

  private async hop(ms: number): Promise<void> {
    if (ms <= 0) {
      return;
    }
    this.simMs += ms;
    await new Promise((r) => setTimeout(r, ms));
  }

  /** Opens a session from `from` to the node `toUuid` through the link: refuses like the OS would (asleep) or like a dead path (partition), else a real mutual-TLS session. */
  async connect(from: SimNode, toUuid: string): Promise<SimSession> {
    const to = this.byUuid(toUuid);
    if (to === undefined) {
      throw new SimFailure(`no simulated node has uuid ${toUuid}`);
    }
    const link = this.link(from, to);
    this.stats.connectAttempts++;
    if (link.partitioned) {
      this.stats.connectRefused++;
      throw new Error(`connect ETIMEDOUT ${to.name} (sim: partition ${from.name}<->${to.name})`);
    }
    if (!to.listening) {
      this.stats.connectRefused++;
      throw new Error(`connect ECONNREFUSED ${to.name} (sim: asleep or killed)`);
    }
    await this.hop(link.delayMs);
    const session = await connectToPeer({ identity: from.keys, host: '127.0.0.1', port: to.port, expectedPeerPublicKey: to.keys.publicKey, pairSecret: this.pairSecret(from, to) });
    const ctx: LinkContext = { from, to, net: this };
    let requestDropped = false;
    const wrapped: SimSession = {
      send: (frame) => {
        const frames = link.onRequest ? link.onRequest(frame, ctx) : [frame];
        if (frames.length === 0) {
          this.stats.requestsDropped++;
          requestDropped = true;
        }
        for (const f of frames) {
          this.stats.framesOut++;
          session.send(f);
        }
      },
      next: async () => {
        // A dropped request can never be answered: say so at once instead of making every scenario wait for a real timeout (and flake under load).
        if (requestDropped) {
          throw new Error('connection reset (sim: request lost on the way, the receiver saw nothing)');
        }
        const answer = await session.next();
        await this.hop(link.delayMs);
        const out = link.onAnswer ? link.onAnswer(answer, ctx) : answer;
        if (out === DROP) {
          this.stats.answersDropped++;
          throw new Error('connection reset (sim: answer lost on the way)');
        }
        this.stats.framesIn++;
        return out;
      },
      close: () => {
        this.open.delete(wrapped);
        session.close();
      },
    };
    this.open.add(wrapped);
    return wrapped;
  }

  // ---- accounting ----

  /** Called by `SimNode.send`; scenarios that build messages themselves call it too. */
  track(from: SimNode, id: string): void {
    if (!this.tracked.some((t) => t.id === id)) {
      this.tracked.push({ from, id });
    }
  }

  report(): Report {
    let acked = 0;
    let expired = 0;
    let waiting = 0;
    let lost = 0;
    let handlerRuns = 0;
    let duplicates = 0;
    for (const t of this.tracked) {
      const runs = this.nodes.reduce((n, node) => n + node.seen.filter((m) => m.id === t.id).length, 0);
      handlerRuns += runs;
      duplicates += Math.max(0, runs - 1);
      const inOutbox = t.from.outbox.list().some((e) => e.id === t.id);
      const wasExpired = t.from.outboxAudit.some((e) => e['event'] === 'app-message-expired' && e['id'] === t.id);
      if (inOutbox) {
        waiting++;
      } else if (wasExpired) {
        expired++;
      } else {
        acked++;
        // Gone from the outbox without expiry = acknowledged: it must have been handled. Anything else is a silent loss.
        if (runs === 0) {
          lost++;
        }
      }
    }
    const messages = this.tracked.length;
    const frames = this.stats.framesOut + this.stats.framesIn;
    return { messages, acked, waiting, expired, lost, handlerRuns, duplicates, ...this.stats, framesPerMessage: messages === 0 ? 0 : Math.round((frames / messages) * 100) / 100 };
  }

  async close(): Promise<void> {
    for (const s of [...this.open]) s.close();
    for (const n of this.nodes) if (n.listening) {
      await n.sleep();
    }
    rmSync(this.root, { recursive: true, force: true });
  }
}

export interface Report extends NetStats {
  messages: number;
  acked: number;
  waiting: number;
  expired: number;
  /** Acknowledged (removed from the outbox without expiry) but never handled: must be 0. */
  lost: number;
  handlerRuns: number;
  /** Handler runs beyond the first, per message id: must be 0. */
  duplicates: number;
  framesPerMessage: number;
}
