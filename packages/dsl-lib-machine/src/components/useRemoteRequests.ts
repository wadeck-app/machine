import { useCallback, useEffect, useRef, useState } from 'react';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import type { AllowApi } from '../lib/allowFlow.js';
import { fetchRemoteRequests, type RemoteOutcome, type RemotePeer } from '../lib/remoteRequestsFlow.js';
import { useAdminKey } from './useAdminKey.js';

/** The page pulls the requests of the other machines this often while it is visible and the key is unlocked. A peer answers at most 6 requests-list per minute. */
export const PULL_EVERY_MS = 15_000;
/** A pull that starts within this time after another one (the unlock pulled with the passphrase, then the holder changed) is not repeated. */
const SETTLE_MS = 5_000;

export interface RemoteLoaded {
  at: number;
  outcomes: RemoteOutcome[];
}

export interface RemoteRequests {
  loaded: RemoteLoaded | null;
  pulling: boolean;
  /** A failure of the whole pull (not one of a peer): shown by the page. Null when the last pull went through. */
  error: string | null;
  /** The key held in this page is unlocked now. */
  unlocked: boolean;
  /** Pulls now with the held key (the Refresh button). */
  refresh: () => void;
  /** Unlocks with the passphrase (taken once, never kept) and pulls; resolves when done, rejects with the reason (a wrong passphrase keeps the dialog open). */
  unlockAndPull: (take: () => string | null) => Promise<void>;
}

/**
 * The requests of the OTHER machines (decision 74), pulled by this page: signed in the browser with the held admin key, never asking for a passphrase from the
 * timer. Pulls once the key is unlocked (by the Unlock button, the key chip or an Allow) and every 15 s while the page is visible and the key stays unlocked.
 * What the last pull got stays on screen when the key locks (the page says when it was loaded), because nothing can refresh it without the passphrase.
 */
export function useRemoteRequests(input: { api: AllowApi; selfUuid: string | undefined; peers: RemotePeer[]; enabled: boolean }): RemoteRequests {
  const { unlocked } = useAdminKey();
  const [loaded, setLoaded] = useState<RemoteLoaded | null>(null);
  const [pulling, setPulling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const lastStart = useRef(0);
  // The latest inputs, read by the timer without restarting it each time the page's machine list is polled.
  const latest = useRef(input);
  latest.current = input;
  const peersKey = input.peers.map((p) => p.uuid).join(',');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const pull = useCallback((passphrase: string | null, automatic: boolean): Promise<void> => {
    const { api, selfUuid, peers } = latest.current;
    if (selfUuid === undefined || peers.length === 0 || inFlight.current) {
      return Promise.resolve();
    }
    inFlight.current = true;
    lastStart.current = Date.now();
    if (mounted.current) {
      setPulling(true);
    }
    return fetchRemoteRequests(api, { selfUuid, peers, passphrase, now: Math.floor(Date.now() / 1000), automatic }).then(
      (outcomes) => {
        inFlight.current = false;
        if (mounted.current) {
          setLoaded({ at: Date.now(), outcomes });
          setError(null);
          setPulling(false);
        }
      },
      (e: unknown) => {
        inFlight.current = false;
        if (mounted.current) {
          setPulling(false);
          // The key locked between two pulls: not a failure, the page shows the Unlock line.
          if (!(automatic && adminKeyHolder.current() === null)) {
            setError((e as Error).message);
          }
        }
        if (!automatic) {
          throw e;
        }
      },
    );
  }, []);

  useEffect(() => {
    if (!input.enabled || !unlocked || input.peers.length === 0) {
      return undefined;
    }
    const visible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const tick = (): void => {
      if (visible()) {
        void pull(null, true).catch(() => undefined);
      }
    };
    // Right after the unlock (a pull with the passphrase may have just run: it is not repeated), then every 15 s.
    if (Date.now() - lastStart.current >= SETTLE_MS) {
      tick();
    }
    const timer = setInterval(tick, PULL_EVERY_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
    // `peers` is read through `latest`: only a change of WHICH machines are trusted restarts the pulls.
  }, [input.enabled, unlocked, peersKey, pull]);

  const refresh = useCallback(() => {
    void pull(null, false).catch(() => undefined);
  }, [pull]);

  const unlockAndPull = useCallback(
    (take: () => string | null) => {
      // The passphrase is a local variable of this call: read and cleared from the field at once, never stored.
      let passphrase = take();
      return pull(passphrase, false).finally(() => {
        passphrase = '';
      });
    },
    [pull],
  );

  return { loaded, pulling, error, unlocked, refresh, unlockAndPull };
}
