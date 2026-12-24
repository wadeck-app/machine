import { useEffect, useRef, useState } from 'react';
import { HOLD_MS, deriveNetwork, holdStates, type HeldEntry, type NetworkMachine, type NetworkReach } from '../lib/networkState.js';
import type { RemoteRequests } from './useRemoteRequests.js';

export interface NetworkMachinesInput {
  peers: Array<{ uuid: string; name: string }>;
  reachability: Record<string, NetworkReach>;
  remoteState: RemoteRequests;
  /** The number of requests listed per machine uuid. */
  held: Record<string, number>;
}

/**
 * The state of each other machine, from the probe and the pulls (networkState.ts), held: a state shown stays HOLD_MS before another replaces it, and a read under a second is not told.
 * Renders again while a read runs (to tell it after a second) and when a kept state may be replaced; `nowMs` is the instant the states were derived for.
 */
export function useNetworkMachines({ peers, reachability, remoteState, held }: NetworkMachinesInput): { machines: NetworkMachine[]; nowMs: number } {
  const [, setTick] = useState(0);
  const startedAt = useRef<number | null>(null);
  const kept = useRef<Record<string, HeldEntry>>({});
  const pulling = remoteState.reading;

  useEffect(() => {
    if (!pulling) {
      startedAt.current = null;
      return undefined;
    }
    startedAt.current ??= Date.now();
    const timer = setInterval(() => setTick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [pulling]);

  const nowMs = Date.now();
  const derived = deriveNetwork({
    peers,
    reachability,
    // A machine whose page is only what is kept here (it did not answer) is a failed read for its chip.
    outcomes: remoteState.loaded?.outcomes.map((o) => (o.ok && o.page.offline !== undefined ? { peer: o.peer, ok: false, message: o.page.offline.message } : { peer: o.peer, ok: o.ok, ...(o.ok ? {} : { message: o.message }) })) ?? null,
    loadedAt: remoteState.loaded?.at ?? null,
    answered: remoteState.answered,
    pulling,
    asked: remoteState.asked,
    skipped: remoteState.skipped.map((p) => p.uuid),
    readingMs: pulling && startedAt.current !== null ? nowMs - startedAt.current : 0,
    held,
  });
  const result = holdStates(kept.current, derived, nowMs, HOLD_MS);
  kept.current = result.held;

  const recheckAt = result.recheckAt;
  useEffect(() => {
    if (recheckAt === null) {
      return undefined;
    }
    const timer = setTimeout(() => setTick((n) => n + 1), Math.max(0, recheckAt - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [recheckAt]);

  return { machines: result.shown, nowMs };
}
