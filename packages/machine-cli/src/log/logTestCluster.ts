import { buildAppMessage, generateSigningKeyPair, MemoryCounterStore, MemoryDecidedStore, MemoryVoterStore, parseJsonObject, type SigningKeyPair, verifyAppMessage } from '@wadeck-app/machine-core';
import { createLogService, type AppliedCommand, type LogApplier, type LogNode, type LogServiceDeps,type LogTopic, type LogWire } from './logService.js';
import { DEFAULT_LOG_SETTINGS, type LogSettings } from './logSettings.js';
import { MemoryAppliedStore, MemoryPendingStore } from './logStores.js';
import { AwaitTracker, MemoryAwaitStore } from './awaitTracker.js';

// Test helper (not production code): N daemons-in-memory running the REAL log service over a fake network. A machine is `awake` (its handlers are called) or
// asleep (messages to it are lost). Backoff randomness is seeded per machine.

export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface TestMachine {
  id: string;
  node: LogNode;
  applied: AppliedCommand[];
  appliedStore: MemoryAppliedStore;
  stores: { voter: MemoryVoterStore; counter: MemoryCounterStore; decided: MemoryDecidedStore; applied: MemoryAppliedStore; pending: MemoryPendingStore };
  /** Origin side of the awaited call (only with `reports: true`): receives the `log-outcome` of the others. */
  awaits: AwaitTracker;
  /** What this machine's tracker audited. */
  awaitAudit: Record<string, unknown>[];
}

export interface TestCluster {
  ids: string[];
  machines: Map<string, TestMachine>;
  asleep: Set<string>;
  /** Awake but too slow for the probe: left out of every reached set, messages to and from them are still delivered. */
  slow: Set<string>;
  /** Tests: the clock of every service (epoch seconds) and their settings (mutable). */
  clock: { seconds: number };
  settings: LogSettings;
  sent: { from: string; to: string; topic: LogTopic }[];
  /** Every line the services logged, prefixed by the machine id. */
  logs: string[];
  /** `reports: true`: every `log-outcome` handed to the wire, delivered or kept in `outbox` (the origin or the sender is asleep: like the app-message outbox, delivered at the wake of the origin). */
  reports: { from: string; to: string; body: Record<string, unknown>; lifetimeSeconds: number }[];
  outbox: { from: string; to: string; payload: Uint8Array }[];
  m: (id: string) => TestMachine;
  /** The signing keys of the machines (a test can forge or sign as one of them). */
  keys: Map<string, SigningKeyPair>;
  /** Marks asleep: its handlers are not called and what it sends is not delivered either. */
  sleep: (id: string) => void;
  /** Wakes it, then `start()` (the daemon starts: catch-up). */
  wake: (id: string) => Promise<void>;
  /** The daemon of `id` stops and starts again on the SAME stores (a new service object: the in-memory state is lost, the files stay). */
  restart: (id: string) => void;
}

export function makeTestCluster(n: number, options: { settings?: Partial<LogSettings>; startAll?: boolean; seeds?: number[]; extraAppliers?: (id: string) => Record<string, LogApplier>; reports?: boolean; envelope?: boolean; files?: (id: string) => LogServiceDeps['files']; support?: (id: string) => LogServiceDeps['support'] } = {}): TestCluster {
  const ids = Array.from({ length: n }, (_, i) => `m${i + 1}`);
  const keys = new Map<string, SigningKeyPair>(ids.map((id) => [id, generateSigningKeyPair()]));
  const settings: LogSettings = { ...DEFAULT_LOG_SETTINGS, replyTimeoutMs: 400, backoffMinMs: 1, backoffMaxMs: 15, ...options.settings };
  const asleep = new Set<string>();
  const machines = new Map<string, TestMachine>();
  const cluster: TestCluster = {
    ids,
    machines,
    asleep,
    slow: new Set<string>(),
    sent: [],
    logs: [],
    reports: [],
    clock: { seconds: 1_000_000 },
    settings,
    outbox: [],
    m: (id) => machines.get(id)!,
    keys,
    sleep: (id) => void asleep.add(id),
    restart: (id) => {
      const mach = machines.get(id)!;
      mach.node.stop();
      mach.node = build(id, ids.indexOf(id), mach.stores);
      mach.node.start();
    },
    wake: async (id) => {
      asleep.delete(id);
      machines.get(id)!.node.start();
      // the app-message outbox delivers what waited for this machine
      for (const queued of cluster.outbox.filter((q) => q.to === id)) {
        cluster.outbox.splice(cluster.outbox.indexOf(queued), 1);
        await machines.get(id)!.node.handle('log-outcome', queued.from, queued.payload);
      }
    },
  };
  // `envelope: true`: every message is built, sealed and verified as a real app-message, so its size caps apply
  const uuidOf = (id: string): string => `00000000-0000-4000-8000-${String(ids.indexOf(id) + 1).padStart(12, '0')}`;
  const overTheWire = (from: string, to: string, topic: string, payload: Uint8Array): Uint8Array => {
    const message = buildAppMessage({ origin: uuidOf(from), originPrivateKeyPkcs8: keys.get(from)!.privateKeyPkcs8, to: uuidOf(to), recipientIdentityPublicKey: keys.get(to)!.publicKey, topic, payload, now: cluster.clock.seconds });
    const verified = verifyAppMessage(message, { selfUuid: uuidOf(to), identityPrivateKeyPkcs8: keys.get(to)!.privateKeyPkcs8, now: cluster.clock.seconds, resolveOrigin: () => ({ publicKey: keys.get(from)!.publicKey, serial: 1 }), isAllowed: () => true });
    if (!verified.ok) {
      throw new Error(`${to} refused the message (${verified.reason}): ${verified.message}`);
    }
    return verified.payload;
  };
  const build = (id: string, i: number, stores: TestMachine['stores']): LogNode => {
    const wire: LogWire = {
      send: async (to, topic, payload) => {
        cluster.sent.push({ from: id, to, topic });
        if (asleep.has(id)) {
          return;
        }
        if (asleep.has(to)) {
          return;
        }
        await new Promise((r) => setImmediate(r));
        await machines.get(to)!.node.handle(topic, id, options.envelope === true ? overTheWire(id, to, topic, payload) : payload);
      },
    };
    const applied = machines.get(id)?.applied ?? [];
    const node = createLogService({
      self: { uuid: id, privateKeyPkcs8: keys.get(id)!.privateKeyPkcs8 },
      stores,
      wire,
      peers: () => ids.filter((x) => x !== id),
      probe: async () => ids.filter((x) => x !== id && !asleep.has(x) && !cluster.slow.has(x)),
      resolveKey: (u) => keys.get(u)?.publicKey,
      now: () => cluster.clock.seconds,
      settings: () => settings,
      random: seeded(options.seeds?.[i] ?? 1000 + i * 7919),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: (line) => void cluster.logs.push(`${id}: ${line}`),
      ...(options.files?.(id) === undefined ? {} : { files: options.files(id)! }),
      ...(options.support?.(id) === undefined ? {} : { support: options.support(id)! }),
      ...(options.reports === true
        ? {
            awaits: machines.get(id)!.awaits,
            report: {
              send: async (to: string, payload: Uint8Array, lifetimeSeconds: number) => {
                cluster.reports.push({ from: id, to, body: parseJsonObject(Buffer.from(payload).toString('utf8'), 'a report payload'), lifetimeSeconds });
                if (asleep.has(id) || asleep.has(to)) {
                  cluster.outbox.push({ from: id, to, payload });
                  return;
                }
                await machines.get(to)!.node.handle('log-outcome', id, payload);
              },
            },
          }
        : {}),
    });
    node.registerApplier('demo', {
      // the demo applier only records the call: calling it again is harmless
      idempotent: true,
      apply: (cmd) => {
        applied.push(cmd);
      },
    });
    for (const [topic, applier] of Object.entries(options.extraAppliers?.(id) ?? {})) node.registerApplier(topic, applier);
    return node;
  };
  ids.forEach((id, i) => {
    const appliedStore = new MemoryAppliedStore();
    const stores = { voter: new MemoryVoterStore(), counter: new MemoryCounterStore(), decided: new MemoryDecidedStore(), applied: appliedStore, pending: new MemoryPendingStore() };
    const applied: AppliedCommand[] = [];
    const awaitAudit: Record<string, unknown>[] = [];
    const awaits = new AwaitTracker({ store: new MemoryAwaitStore(), settings, now: () => 1_000_000_000, self: id, probe: async () => false, audit: (r) => void awaitAudit.push(r) });
    machines.set(id, { id, node: undefined as unknown as LogNode, applied, appliedStore, stores, awaits, awaitAudit });
    machines.get(id)!.node = build(id, i, stores);
  });
  if (options.startAll !== false) {
    for (const id of ids) if (!asleep.has(id)) {
      machines.get(id)!.node.start();
    }
  }
  return cluster;
}

export async function waitFor(check: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timeout after ${timeoutMs} ms waiting for: ${what}`);
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}
