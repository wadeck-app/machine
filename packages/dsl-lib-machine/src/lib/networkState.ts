// The state of the OTHER machines on the Requests page, derived only from what the page holds (no state is invented):
//   - the probe of the daemon (Machines source: `reachableState` direct | not-direct | unknown, its text, the epoch second of the last check or last direct contact);
//   - the last pull of the requests (answered or failed per machine, and when the page loaded it);
//   - the pull in progress (which machines already answered, how long it lasts).
// The relay presence is NOT on the page (the backend says so), so "Offline" means "no direct authenticated connection now", never "powered off".
// Pure: no clock, no React. The hold of a state (a state is not replaced faster than a person reads) is `holdStates`, driven by the hook.

import { peerFailureKind, type PeerFailureKind } from './peerFailureWording.js';

export type NetworkKind = 'reading' | 'slow' | 'online' | 'offline' | 'unreachable' | 'unknown';

/** A read shorter than this is never told: the machine keeps its last state. */
export const MIN_READING_MS = 1000;
/** A read longer than this is told as slow (only for a machine that is not known offline). */
export const SLOW_MS = 5000;
/** A state shown is kept at least this long before another replaces it. */
export const HOLD_MS = 3000;

export interface NetworkReach {
  /** `direct`, `not-direct`, `unknown` or `self` (the Machines source). */
  state: string;
  text: string;
  /** Epoch seconds: the check of a direct machine, the last direct contact of one that is not. */
  seenAt?: number;
}

export interface NetworkInput {
  peers: Array<{ uuid: string; name: string }>;
  reachability: Record<string, NetworkReach>;
  /** The outcomes of the last pull, null before the first one. */
  outcomes: Array<{ peer: { uuid: string }; ok: boolean; message?: string }> | null;
  /** Epoch ms of the last pull. */
  loadedAt: number | null;
  /** The uuids that answered (or failed) in the running pull. */
  answered: string[];
  pulling: boolean;
  /** The running pull was asked for by the person (Refresh, Unlock): the machines being read show their loading at once, not after MIN_READING_MS. */
  asked?: boolean;
  /** The uuids the running pull did not ask (known offline, held back by the timer): never loading. */
  skipped?: string[];
  /** How long the running pull lasts (0 when none runs). */
  readingMs: number;
  /** The number of requests held or refused per machine uuid. */
  held: Record<string, number>;
}

export interface NetworkMachine {
  uuid: string;
  name: string;
  kind: NetworkKind;
  label: string;
  /** Epoch seconds, only when the data says it. */
  seenAt?: number;
  /** The one detail on demand (a fold or a tooltip). */
  detail: string;
  count: number;
  /** The machine is being read now (asked, not answered or failed yet): its chip shows the loading icon whatever its state is. Not held with the state. */
  loading?: boolean;
}

const LABELS: Record<NetworkKind, string> = { reading: 'Reading', slow: 'Slow', online: 'Online', offline: 'Offline', unreachable: 'Unreachable', unknown: 'Not read yet' };

// A failed read says its cause, in the words of the failure lines of the page (peerFailureWording.ts).
const FAILED_LABEL: Record<PeerFailureKind, string> = { unreachable: 'Unreachable', 'too-old': 'Needs update', 'needs-key': 'Needs admin key', module: 'Read failed', other: 'Read failed' };

const make = (base: { uuid: string; name: string; count: number }, kind: NetworkKind, detail: string, seenAt?: number): NetworkMachine => ({
  ...base,
  kind,
  label: LABELS[kind],
  detail,
  ...(seenAt !== undefined ? { seenAt } : {}),
});

/** One entry per peer, in the order of `peers`. */
export function deriveNetwork(input: NetworkInput): NetworkMachine[] {
  return input.peers.map((p) => ({ ...deriveOne(input, p), loading: isLoading(input, p.uuid) }));
}

// Being read: asked by this pull and no answer yet. A machine known offline or skipped by the timer is not asked, so it never loads.
function isLoading(input: NetworkInput, uuid: string): boolean {
  if (!input.pulling || input.answered.includes(uuid) || (input.skipped ?? []).includes(uuid) || input.reachability[uuid]?.state === 'not-direct') {
    return false;
  }
  return input.asked === true || input.readingMs >= MIN_READING_MS;
}

function deriveOne(input: NetworkInput, p: { uuid: string; name: string }): NetworkMachine {
  const base = { uuid: p.uuid, name: p.name, count: input.held[p.uuid] ?? 0 };
  const reach = input.reachability[p.uuid];
  const outcome = input.outcomes?.find((o) => o.peer.uuid === p.uuid);
  // Known not reachable directly: said as it is, never "slow to answer" nor "reading".
  if (reach?.state === 'not-direct') {
    return make(base, 'offline', reach.text, reach.seenAt);
  }
  if (input.pulling && !input.answered.includes(p.uuid)) {
    if (input.readingMs >= SLOW_MS) {
      return make(base, 'slow', `Still waiting for its answer (${Math.round(input.readingMs / 1000)} s).`);
    }
    if (input.readingMs >= MIN_READING_MS) {
      return make(base, 'reading', 'Waiting for its answer.');
    }
  }
  if (outcome !== undefined && !outcome.ok) {
    return { ...make(base, 'unreachable', outcome.message ?? 'It did not answer.'), label: FAILED_LABEL[peerFailureKind(outcome.message ?? '')] };
  }
  if (outcome?.ok === true) {
    return make(base, 'online', 'It answered the last read.', input.loadedAt === null ? undefined : Math.floor(input.loadedAt / 1000));
  }
  if (reach?.state === 'direct') {
    return make(base, 'online', reach.text, reach.seenAt);
  }
  return make(base, 'unknown', 'Not read yet.');
}

export interface HeldEntry {
  machine: NetworkMachine;
  /** Epoch ms when this state started to be shown. */
  since: number;
}

/**
 * A state is not replaced before it was shown `holdMs`: the page never flips faster than a person reads. The state kept still shows the current request count and seen time of a
 * state of the same kind. `recheckAt` is when the soonest kept state may be replaced (the caller schedules a render), null when nothing is kept.
 */
export function holdStates(prev: Record<string, HeldEntry>, next: NetworkMachine[], now: number, holdMs: number): { held: Record<string, HeldEntry>; shown: NetworkMachine[]; recheckAt: number | null } {
  const held: Record<string, HeldEntry> = {};
  let recheckAt: number | null = null;
  const shown = next.map((m) => {
    const old = prev[m.uuid];
    if (old === undefined) {
      held[m.uuid] = { machine: m, since: now };
      return m;
    }
    if (old.machine.kind === m.kind) {
      held[m.uuid] = { machine: m, since: old.since };
      return m;
    }
    if (now - old.since >= holdMs) {
      held[m.uuid] = { machine: m, since: now };
      return m;
    }
    const keptUntil = old.since + holdMs;
    recheckAt = recheckAt === null ? keptUntil : Math.min(recheckAt, keptUntil);
    // The loading is the live fact (read now or not), never held with the state.
    const kept = { ...old.machine, count: m.count, ...(m.loading === undefined ? {} : { loading: m.loading }) };
    held[m.uuid] = { machine: kept, since: old.since };
    return kept;
  });
  return { held, shown, recheckAt };
}

// Problems first: a person scans for what is wrong.
export const NETWORK_RANK: Record<NetworkKind, number> = { unreachable: 0, offline: 1, slow: 2, reading: 3, unknown: 4, online: 5 };

export function sortNetwork(list: NetworkMachine[], by: 'state' | 'name'): NetworkMachine[] {
  const byName = (a: NetworkMachine, b: NetworkMachine): number => a.name.localeCompare(b.name);
  return [...list].sort(by === 'name' ? byName : (a, b) => NETWORK_RANK[a.kind] - NETWORK_RANK[b.kind] || byName(a, b));
}

export interface NetworkGroup {
  kind: Exclude<NetworkKind, 'online'>;
  title: string;
  machines: NetworkMachine[];
}

export interface NetworkSummary {
  allOk: boolean;
  /** "All 3 machines answered", "1 of 3 machines answered"; empty without machines. */
  line: string;
  groups: NetworkGroup[];
}

const GROUP_TITLES: Record<Exclude<NetworkKind, 'online'>, string> = { unreachable: 'Not answering', slow: 'Answering slowly', offline: 'Offline', reading: 'Reading', unknown: 'Not read yet' };
const GROUP_ORDER: Array<Exclude<NetworkKind, 'online'>> = ['unreachable', 'slow', 'offline', 'reading', 'unknown'];

/** The problems only, grouped by cause in a fixed order; the machines online are only counted. */
export function networkSummary(list: NetworkMachine[]): NetworkSummary {
  if (list.length === 0) {
    return { allOk: false, line: '', groups: [] };
  }
  const ok = list.filter((m) => m.kind === 'online').length;
  const groups = GROUP_ORDER.flatMap((kind) => {
    const machines = list.filter((m) => m.kind === kind);
    return machines.length === 0 ? [] : [{ kind, title: GROUP_TITLES[kind], machines }];
  });
  if (ok === list.length) {
    return { allOk: true, line: list.length === 1 ? 'The machine answered' : `All ${list.length} machines answered`, groups };
  }
  return { allOk: false, line: `${ok} of ${list.length} ${list.length === 1 ? 'machine' : 'machines'} answered`, groups };
}

/** "just now", "90 s ago", "10 min ago", "5 h ago", "3 d ago"; empty when the time is not known. */
export function seenText(seenAtSeconds: number | undefined, nowMs: number): string {
  if (seenAtSeconds === undefined) {
    return '';
  }
  const s = Math.max(0, Math.round(nowMs / 1000 - seenAtSeconds));
  if (s < 30) {
    return 'just now';
  }
  if (s <= 120) {
    return `${s} s ago`;
  }
  if (s < 2 * 3600) {
    return `${Math.round(s / 60)} min ago`;
  }
  if (s < 48 * 3600) {
    return `${Math.round(s / 3600)} h ago`;
  }
  return `${Math.round(s / 86_400)} d ago`;
}
