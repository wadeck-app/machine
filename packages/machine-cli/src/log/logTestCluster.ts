import { MemoryCounterStore, MemoryDecidedStore, MemoryVoterStore, generateSigningKeyPair, type SigningKeyPair } from '@wadeck-app/machine-core';
import { createLogService, type AppliedCommand, type LogApplier, type LogNode, type LogTopic, type LogWire } from './logService.js';
import { DEFAULT_LOG_SETTINGS, type LogSettings } from './logSettings.js';
import { MemoryAppliedStore, MemoryPendingStore } from './logStores.js';

// Test helper (not production code): N daemons-in-memory running the REAL log service over a fake network. A machine is `awake` (its handlers are called) or
// asleep (messages to it are lost, or kept and delivered when it wakes with `queueForSleepers`). Backoff randomness is seeded per machine.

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
}

export interface TestCluster {
  ids: string[];
  machines: Map<string, TestMachine>;
  asleep: Set<string>;
  sent: { from: string; to: string; topic: LogTopic }[];
  /** Every line the services logged, prefixed by the machine id. */
  logs: string[];
  queueForSleepers: boolean;
  m: (id: string) => TestMachine;
  /** Marks asleep: its handlers are not called and what it sends is not delivered either. */
  sleep: (id: string) => void;
  /** Wakes it and delivers what was queued for it, then `start()` (the daemon starts: catch-up). */
  wake: (id: string) => Promise<void>;
  /** The daemon of `id` stops and starts again on the SAME stores (a new service object: the in-memory state is lost, the files stay). */
  restart: (id: string) => void;
}

export function makeTestCluster(n: number, options: { settings?: Partial<LogSettings>; startAll?: boolean; seeds?: number[]; extraAppliers?: (id: string) => Record<string, LogApplier> } = {}): TestCluster {
  const ids = Array.from({ length: n }, (_, i) => `m${i + 1}`);
  const keys = new Map<string, SigningKeyPair>(ids.map((id) => [id, generateSigningKeyPair()]));
  const settings: LogSettings = { ...DEFAULT_LOG_SETTINGS, replyTimeoutMs: 400, backoffMinMs: 1, backoffMaxMs: 15, ...options.settings };
  const asleep = new Set<string>();
  const queued = new Map<string, { from: string; topic: LogTopic; payload: Uint8Array }[]>();
  const machines = new Map<string, TestMachine>();
  const cluster: TestCluster = {
    ids,
    machines,
    asleep,
    sent: [],
    logs: [],
    queueForSleepers: false,
    m: (id) => machines.get(id)!,
    sleep: (id) => void asleep.add(id),
    restart: (id) => {
      const mach = machines.get(id)!;
      mach.node.stop();
      mach.node = build(id, ids.indexOf(id), mach.stores);
      mach.node.start();
    },
    wake: async (id) => {
      asleep.delete(id);
      const waiting = queued.get(id) ?? [];
      queued.delete(id);
      machines.get(id)!.node.start();
      for (const q of waiting) await machines.get(id)!.node.handle(q.topic, q.from, q.payload).catch(() => undefined);
    },
  };
  const build = (id: string, i: number, stores: TestMachine['stores']): LogNode => {
    const wire: LogWire = {
      send: async (to, topic, payload) => {
        cluster.sent.push({ from: id, to, topic });
        if (asleep.has(id)) return;
        if (asleep.has(to)) {
          if (cluster.queueForSleepers) queued.set(to, [...(queued.get(to) ?? []), { from: id, topic, payload }]);
          return;
        }
        await new Promise((r) => setImmediate(r));
        await machines.get(to)!.node.handle(topic, id, payload);
      },
    };
    const applied = machines.get(id)?.applied ?? [];
    const node = createLogService({
      self: { uuid: id, privateKeyPkcs8: keys.get(id)!.privateKeyPkcs8 },
      stores,
      wire,
      peers: () => ids.filter((x) => x !== id),
      probe: async () => ids.filter((x) => x !== id && !asleep.has(x)),
      resolveKey: (u) => keys.get(u)?.publicKey,
      now: () => 1_000_000,
      settings: () => settings,
      random: seeded(options.seeds?.[i] ?? 1000 + i * 7919),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: (line) => void cluster.logs.push(`${id}: ${line}`),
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
    machines.set(id, { id, node: undefined as unknown as LogNode, applied, appliedStore, stores });
    machines.get(id)!.node = build(id, i, stores);
  });
  if (options.startAll !== false) for (const id of ids) if (!asleep.has(id)) machines.get(id)!.node.start();
  return cluster;
}

export async function waitFor(check: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout after ${timeoutMs} ms waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
