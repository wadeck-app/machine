import dgram from 'node:dgram';
import { randomBytes } from 'node:crypto';
import {
  DISCOVERY_GROUP,
  DISCOVERY_PORT,
  HintTable,
  broadcastOf,
  buildAnnounce,
  buildQuery,
  collectCandidates,
  createDiscoveryReceiver,
  decodeDatagram,
  discoveryStatusLine,
  isUsableScanSource,
  encodeScan,
  planInterfaces,
  planScanInterfaces,
  scanPublicNote,
  type CategoryRead,
  type Candidate,
  type DiscoveryMode,
  type DiscoveryPeer,
  type Hint,
  type InterfacePlan,
  type NetworkInterfacesShape,
  type ScanAnswerDatagram,
} from '@wadeck-app/machine-core';
import type { StoredHint } from './discoveryStore.js';

// LAN discovery, the I/O side (lan-discovery.md 8): one UDP socket on the wildcard address (a socket bound to a unicast address does not receive
// broadcast on Linux and macOS: UNVERIFIED on the user's machines), group membership and send interface per ACTIVE interface, every datagram parsed by
// the pure receiver of machine-core. The socket is injected (same pattern as `WakeSocket`): the tests send nothing to a network. Nothing active means
// no socket at all.

export interface DiscoverySocket {
  bind(port: number): Promise<void>;
  addMembership(group: string, iface: string): void;
  setMulticastInterface(address: string): void;
  setMulticastLoopback(on: boolean): void;
  setBroadcast(on: boolean): void;
  send(packet: Buffer, port: number, address: string): Promise<void>;
  onMessage(cb: (msg: Buffer, address: string, port: number) => void): void;
  close(): void;
}
export type DiscoverySocketFactory = () => DiscoverySocket;

/** UDP over `dgram`. An error with no listener would crash the process: it is reported by the call that was waiting, or logged by the service. */
export function realDiscoverySocket(): DiscoverySocket {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', () => undefined);
  return {
    bind: (port) =>
      new Promise((resolve, reject) => {
        socket.once('error', reject);
        socket.bind(port, '0.0.0.0', () => {
          socket.off('error', reject);
          resolve();
        });
      }),
    addMembership: (group, iface) => socket.addMembership(group, iface),
    setMulticastInterface: (address) => socket.setMulticastInterface(address),
    setMulticastLoopback: (on) => socket.setMulticastLoopback(on),
    setBroadcast: (on) => socket.setBroadcast(on),
    send: (packet, port, address) => new Promise((resolve, reject) => socket.send(packet, port, address, (e) => (e ? reject(e) : resolve()))),
    onMessage: (cb) => socket.on('message', (msg, rinfo) => cb(msg, rinfo.address, rinfo.port)),
    close: () => {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    },
  };
}

export interface DiscoveryServiceDeps {
  selfUuid: string;
  selfName: () => string;
  /** First 16 hex characters of the key id of this machine (announced to a scan, information only). */
  keyIdPrefix: () => string;
  peerPort: () => number;
  /** Trusted, non-revoked peers with the pair secret shared with each. */
  peers: () => DiscoveryPeer[];
  peerName?: (uuid: string) => string;
  mode: () => DiscoveryMode;
  /** An introduction window is open on this machine. */
  windowOpen: () => boolean;
  interfaces: () => NetworkInterfacesShape;
  categories: () => Promise<CategoryRead>;
  platform: NodeJS.Platform;
  now: () => number;
  socket: DiscoverySocketFactory;
  log: (line: string) => void;
  /** Writes the hints heard (discovered.json). May throw: it is logged, never fatal. */
  persist?: (hints: StoredHint[]) => void;
  /** Peers that answer on TCP yet were not heard (for the status line). */
  reachableButSilent?: () => string[];
  random?: (n: number) => Buffer;
  /** A scan of the LAN from this address is being answered (a window is open): the window shows it to the person who opened it. */
  onScanAnswered?: (address: string) => void;
  /** Waits before an answer to a scan (jitter against multicast reflection, T-150). */
  delay?: (ms: number) => Promise<void>;
  jitterMs?: () => number;
}

export interface DiscoveryServiceStatus {
  line: string;
  mode: DiscoveryMode;
  active: { name: string; address: string }[];
  skipped: { name: string; reason: string }[];
  bindError?: string;
  windowOpen: boolean;
  heard: number;
  peers: number;
}

export interface DiscoveryService {
  /** Recomputes which interfaces are active (mode, window, network category) and opens or closes the socket accordingly. */
  refresh(): Promise<void>;
  /** One announce on every active interface, to the group and to the subnet broadcast. */
  announce(): Promise<void>;
  /** What to tell the person who opened a window about the networks that are not scanned (public: `join --via`), after a fresh look at the interfaces. Undefined: nothing to say, or no window. */
  scanNote(): Promise<string | undefined>;
  /** "I look for this peer" (a failing run or ping). */
  query(peerUuid: string): Promise<void>;
  hints(peerUuid: string): Hint[];
  status(): DiscoveryServiceStatus;
  /** Announces at 0, 2 and 6 s then every 60 s, and refreshes every 2 s. */
  start(): void;
  stop(): void;
}

const JITTER_MAX_MS = 500;
const LOG_GAP_MS = 60_000;
/** N5: kinds are keyed by (spoofable) destination: the table is bounded, the oldest goes first. */
const LOG_KINDS_MAX = 64;
/** N3: the scan keeps at most this many answers, whatever the network sends. */
const MAX_SCAN_ANSWERS = 256;

/** A line at most once a minute per kind, over a bounded number of kinds. */
export function createOnceLog(now: () => number, log: (line: string) => void): { say: (kind: string, line: string) => void; size: () => number } {
  const last = new Map<string, number>();
  return {
    say(kind, line) {
      const at = now();
      const before = last.get(kind);
      if (before !== undefined && at - before < LOG_GAP_MS) {
        return;
      }
      last.delete(kind);
      last.set(kind, at);
      while (last.size > LOG_KINDS_MAX) last.delete(last.keys().next().value as string);
      log(line);
    },
    size: () => last.size,
  };
}

const sameSubnet = (a: string, b: string, mask: string): boolean => {
  const n = (x: string): number => x.split('.').reduce((acc, p) => (acc << 8) + Number(p), 0) >>> 0;
  return ((n(a) ^ n(b)) & n(mask)) >>> 0 === 0;
};

export function createDiscoveryService(deps: DiscoveryServiceDeps): DiscoveryService {
  const random = deps.random ?? randomBytes;
  const delay = deps.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const jitter = deps.jitterMs ?? ((): number => Math.floor(Math.random() * JITTER_MAX_MS));
  const hints = new HintTable();
  let socket: DiscoverySocket | undefined;
  let plan: InterfacePlan = { active: [], skipped: [] };
  // The interfaces where the join scan (use B) is answered: only while a window is open, never Public (#399). Recomputed at every refresh; the window itself is asked live.
  let scanPlan: InterfacePlan = { active: [], skipped: [] };
  let signature = '';
  let bindError: string | undefined;
  let windowOpen = false;
  let modeError: string | undefined;
  const timers: NodeJS.Timeout[] = [];

  /** A line at most once a minute per kind: a flood or a broken disk must not flood the log. */
  const once = createOnceLog(deps.now, deps.log);
  const logOnce = once.say;

  const nameOf = (uuid: string): string => deps.peerName?.(uuid) ?? uuid.slice(0, 8);

  const receiver = createDiscoveryReceiver({
    selfUuid: deps.selfUuid,
    peers: deps.peers,
    localSubnets: () => plan.active,
    now: deps.now,
    // Live check of the window (not the copy of the last refresh, up to 2 s old): a closed window answers no scan, at once.
    scanAnswer: () => (socket === undefined || plan.active.length === 0 || !deps.windowOpen() ? undefined : { port: deps.peerPort(), name: deps.selfName(), keyIdPrefix: deps.keyIdPrefix() }),
    scanSubnets: () => (deps.windowOpen() ? scanPlan.active : []),
    random,
  });

  const persist = (): void => {
    if (deps.persist === undefined) {
      return;
    }
    const now = deps.now();
    try {
      deps.persist(deps.peers().flatMap((p) => hints.get(p.uuid, now).map((h) => ({ uuid: p.uuid, host: h.host, port: h.port, seenAt: h.seenAt }))));
    } catch (e) {
      logOnce('persist', `discovery: discovered.json could not be written (${(e as Error).message}): hints stay in memory only; check the disk and the permissions of the configuration folder`);
    }
  };

  const record = (uuid: string, host: string, port: number): void => {
    try {
      hints.record(uuid, host, port, deps.now());
    } catch (e) {
      logOnce('refused', `discovery: ${(e as Error).message}`);
      return;
    }
    persist();
  };

  async function onMessage(msg: Buffer, address: string, port: number): Promise<void> {
    const outcome = receiver.handle(msg, address);
    switch (outcome.kind) {
      case 'hint':
        record(outcome.peerUuid, outcome.host, outcome.port);
        return;
      case 'skew':
        logOnce(`skew:${outcome.peerUuid}`, `discovery: peer ${nameOf(outcome.peerUuid)} clock differs by about ${outcome.minutes} min: its announces are ignored until the clocks agree (check the date and time of both machines)`);
        return;
      case 'answer-query': {
        record(outcome.peerUuid, outcome.host, outcome.port);
        const peer = deps.peers().find((p) => p.uuid === outcome.peerUuid);
        const iface = plan.active.find((a) => sameSubnet(a.address, outcome.to, a.netmask)) ?? plan.active[0];
        if (peer === undefined || iface === undefined || socket === undefined) {
          return;
        }
        await safeSend(buildAnnounce({ selfUuid: deps.selfUuid, peers: [peer], address: iface.address, port: deps.peerPort(), nowMs: deps.now(), random }), port, outcome.to, iface.address);
        return;
      }
      case 'reply':
        deps.onScanAnswered?.(outcome.to);
        // Jitter: N machines answering one spoofed scan at the same instant would be a reflection burst (T-150).
        await delay(jitter());
        if (socket !== undefined) {
          await safeSend(outcome.payload, port, outcome.to);
        }
        return;
      case 'dropped':
        return;
    }
  }

  async function safeSend(packet: Buffer, port: number, to: string, via?: string): Promise<void> {
    if (socket === undefined) {
      return;
    }
    try {
      if (via !== undefined) {
        socket.setMulticastInterface(via);
      }
      await socket.send(packet, port, to);
    } catch (e) {
      logOnce(`send:${to}`, `discovery: could not send to ${to}:${port} (${(e as Error).message}): check that a firewall does not block outgoing UDP ${DISCOVERY_PORT} and that the network interface is up`);
    }
  }

  const closeSocket = (): void => {
    socket?.close();
    socket = undefined;
  };

  // One refresh at a time: the 2 s tick and the look of `scanNote` must not both bind the socket.
  let queue: Promise<void> = Promise.resolve();
  function refresh(): Promise<void> {
    const next = queue.then(doRefresh, doRefresh);
    queue = next.catch(() => undefined);
    return next;
  }

  async function doRefresh(): Promise<void> {
    windowOpen = deps.windowOpen();
    let mode: DiscoveryMode;
    try {
      mode = deps.mode();
      modeError = undefined;
    } catch (e) {
      // A damaged setting is never read as "off" or "auto": the socket is closed (fail closed) and the state says why, in the log and the status line.
      closeSocket();
      plan = { active: [], skipped: [] };
      scanPlan = { active: [], skipped: [] };
      signature = '';
      if (modeError !== (e as Error).message) {
        deps.log(`discovery: ERROR ${(e as Error).message}`);
      }
      modeError = (e as Error).message;
      return;
    }
    let categories: CategoryRead = { kind: 'undetectable' };
    // The category is needed for use A in auto mode and, during a window, for the scan interfaces (never Public) in every mode but off.
    if (deps.platform === 'win32' && ((mode === 'auto' && !windowOpen) || (mode !== 'off' && windowOpen))) {
      try {
        categories = await deps.categories();
      } catch (e) {
        categories = { kind: 'unknown', cause: (e as Error).message };
      }
    }
    plan = planInterfaces({ mode, platform: deps.platform, interfaces: deps.interfaces(), categories, windowOpen });
    scanPlan = planScanInterfaces({ mode, platform: deps.platform, interfaces: deps.interfaces(), categories, windowOpen });
    const next = JSON.stringify(plan.active);
    if (next === signature && (socket !== undefined || plan.active.length === 0 || bindError !== undefined)) {
      return;
    }
    signature = next;
    closeSocket();
    bindError = undefined;
    if (plan.active.length === 0) {
      return;
    }
    const fresh = deps.socket();
    try {
      await fresh.bind(DISCOVERY_PORT);
      fresh.setBroadcast(true);
      fresh.setMulticastLoopback(false);
      for (const a of plan.active) {
        try {
          fresh.addMembership(DISCOVERY_GROUP, a.address);
        } catch (e) {
          deps.log(`discovery: multicast membership failed on ${a.address} (${a.name}): ${(e as Error).message}; the subnet broadcast still works`);
        }
      }
      fresh.onMessage((msg, address, port) => void onMessage(msg, address, port).catch((e) => logOnce('handler', `discovery: a datagram could not be handled (${(e as Error).message})`)));
      socket = fresh;
      deps.log(`discovery: listening on UDP ${DISCOVERY_PORT} on ${plan.active.map((a) => `${a.address} (${a.name})`).join(', ')}`);
    } catch (e) {
      fresh.close();
      bindError = (e as Error).message;
      deps.log(`discovery: ACTIVE BUT NOT LISTENING: ${bindError} (free UDP port ${DISCOVERY_PORT}, or run machine discovery disable)`);
    }
  }

  async function sendEverywhere(build: (address: string) => Buffer): Promise<void> {
    if (socket === undefined) {
      return;
    }
    for (const a of plan.active) {
      const packet = build(a.address);
      await safeSend(packet, DISCOVERY_PORT, DISCOVERY_GROUP, a.address);
      await safeSend(packet, DISCOVERY_PORT, broadcastOf(a.address, a.netmask), a.address);
    }
  }

  return {
    refresh,
    async scanNote() {
      await refresh();
      return deps.windowOpen() ? scanPublicNote(scanPlan) : undefined;
    },
    async announce() {
      const peers = deps.peers();
      if (peers.length === 0) {
        return;
      }
      await sendEverywhere((address) => buildAnnounce({ selfUuid: deps.selfUuid, peers, address, port: deps.peerPort(), nowMs: deps.now(), random }));
    },
    async query(peerUuid) {
      const target = deps.peers().find((p) => p.uuid === peerUuid);
      if (target === undefined) {
        return;
      }
      await sendEverywhere((address) => buildQuery({ selfUuid: deps.selfUuid, target, address, port: deps.peerPort(), nowMs: deps.now(), random }));
    },
    hints: (peerUuid) => hints.get(peerUuid, deps.now()),
    status() {
      if (modeError !== undefined) {
        return { line: `discovery: ERROR ${modeError}`, mode: 'off' as DiscoveryMode, active: [], skipped: [], windowOpen, heard: 0, peers: deps.peers().length };
      }
      const peers = deps.peers().length;
      const heard = hints.heard(deps.now()).length;
      const input = { mode: deps.mode(), platform: deps.platform, active: plan.active, skipped: plan.skipped, windowOpen, port: DISCOVERY_PORT, bindError, heard, peers, reachableButSilent: heard === 0 ? (deps.reachableButSilent?.() ?? []) : [] };
      return { line: discoveryStatusLine(input), mode: input.mode, active: plan.active.map((a) => ({ name: a.name, address: a.address })), skipped: plan.skipped.map((s) => ({ name: s.name, reason: s.reason })), ...(bindError !== undefined ? { bindError } : {}), windowOpen, heard, peers };
    },
    start() {
      const tick = (): void => void refresh().catch((e) => logOnce('refresh', `discovery: refresh failed (${(e as Error).message})`));
      tick();
      timers.push(setInterval(tick, 2000));
      for (const at of [0, 2000, 6000]) timers.push(setTimeout(() => void this.announce(), at));
      timers.push(setInterval(() => setTimeout(() => void this.announce(), Math.floor(Math.random() * 10_000)).unref(), 60_000));
      for (const t of timers) t.unref();
    },
    stop() {
      for (const t of timers.splice(0)) {
        clearTimeout(t);
        clearInterval(t);
      }
      closeSocket();
    },
  };
}

// ---- the one-shot scan of the CLI (use B) -------------------------------------------------------------------------------------------------------

export interface ScanDeps {
  socket: DiscoverySocketFactory;
  interfaces: () => NetworkInterfacesShape;
  random?: (n: number) => Buffer;
  /** How long to listen after the last scan. */
  listenMs?: number;
  /** When the scan goes out, in ms from the start (default 0, 500 and 1500). */
  sendAtMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  platform?: NodeJS.Platform;
}

/** Sends the fixed 64-byte scan on every eligible interface and returns the machines that answered. No daemon is needed; an answer from off-link or from an unusable address is dropped. */
export async function scanLan(deps: ScanDeps): Promise<{ candidates: Candidate[]; omitted: number }> {
  const plan = planInterfaces({ mode: 'on', platform: deps.platform ?? process.platform, interfaces: deps.interfaces(), categories: { kind: 'undetectable' }, windowOpen: false });
  if (plan.active.length === 0) {
    throw new Error(`no network interface can be scanned (${plan.skipped.length === 0 ? 'none is up with an IPv4 address' : plan.skipped.map((s) => `${s.name}: ${s.reason}`).join('; ')}): connect this machine to the LAN, or give the address of the other machine with --via <host:port>`);
  }
  const random = deps.random ?? randomBytes;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const nonce = Buffer.from(random(8));
  const answers: { from: string; answer: ScanAnswerDatagram }[] = [];
  const socket = deps.socket();
  try {
    await socket.bind(0);
    socket.setBroadcast(true);
    socket.setMulticastLoopback(false);
    socket.onMessage((msg, from) => {
      // N3: nothing is kept that the list would drop anyway (another scan, off-link, not a host address, an unusable destination), and no more than 256.
      if (answers.length >= MAX_SCAN_ANSWERS) {
        return;
      }
      const decoded = decodeDatagram(msg);
      if (decoded.ok && decoded.datagram.type === 'scan-answer' && decoded.datagram.nonce.equals(nonce) && isUsableScanSource(from, plan.active)) {
        answers.push({ from, answer: decoded.datagram });
      }
    });
    const packet = encodeScan(nonce);
    let at = 0;
    for (const when of deps.sendAtMs ?? [0, 500, 1500]) {
      await sleep(Math.max(0, when - at));
      at = when;
      for (const a of plan.active) {
        for (const to of [DISCOVERY_GROUP, broadcastOf(a.address, a.netmask)]) {
          try {
            socket.setMulticastInterface(a.address);
            await socket.send(packet, DISCOVERY_PORT, to);
          } catch {
            // One interface or destination failing is not the end of the scan; an empty result names the causes.
          }
        }
      }
    }
    await sleep(deps.listenMs ?? 3000);
  } finally {
    socket.close();
  }
  return collectCandidates(nonce, answers, plan.active);
}
