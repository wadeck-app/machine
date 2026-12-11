import { useCallback, useEffect, useRef, useState } from 'react';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import type { AllowApi } from '../lib/allowFlow.js';
import { fetchRemoteRequests, peekRemoteRequests, type RemoteOutcome, type RemotePeer } from '../lib/remoteRequestsFlow.js';
import { useAdminKey } from './useAdminKey.js';

/** The page pulls the requests of the other machines this often while it is visible, key locked (peek) or unlocked (signed). A peer answers at most 30 of each per minute. */
export const PULL_EVERY_MS = 15_000;
/** A pull that starts within this time after another one (the unlock pulled with the passphrase, then the holder changed) is not repeated. */
const SETTLE_MS = 5_000;
/** A pull still running after this long is told as slow on the page, naming the peers awaited. */
export const SLOW_AFTER_MS = 5_000;

export interface RemoteLoaded {
  at: number;
  outcomes: RemoteOutcome[];
}

export interface RemoteRequests {
  loaded: RemoteLoaded | null;
  pulling: boolean;
  /** The running pull was asked for by the person (Unlock, Refresh), not by the timer: the page then says it is waiting for the peers. */
  asked: boolean;
  /** The uuids of the peers that already answered (or failed) in the running pull. */
  answered: string[];
  /** The running pull lasts longer than SLOW_AFTER_MS. */
  slow: boolean;
  /** A failure of the whole pull (not one of a peer): shown by the page. Null when the last pull went through. */
  error: string | null;
  /** The key held in this page is unlocked now. */
  unlocked: boolean;
  /** Pulls now with the held key (the Refresh button). */
  refresh: () => void;
  /**
   * Unlocks with the passphrase (taken once, never kept) and pulls. Resolves as soon as the key is unlocked, held and the requests are signed (the peers are then
   * still being asked: `pulling` stays true and a failure of the pull shows in `error`, not in the dialog); rejects with the reason when the unlock or a signature
   * fails (a wrong passphrase keeps the dialog open).
   */
  unlockAndPull: (take: () => string | null) => Promise<void>;
}

/**
 * The requests of the OTHER machines (decision 74), pulled by this page, never asking for a passphrase from the timer. Pulls at once and every 15 s while the page
 * is visible. With the admin key held in this page (unlocked by the Unlock button, the key chip or an Allow) the request is signed in the browser; with the key
 * LOCKED it is the unsigned `requests-peek` (D-requests-peek): a peer that lists this machine among its notice recipients answers without the admin key, another
 * one refuses with the fix (its line is shown, and the Unlock button offers the signed list).
 */
export function useRemoteRequests(input: { api: AllowApi; selfUuid: string | undefined; peers: RemotePeer[]; enabled: boolean }): RemoteRequests {
  const { unlocked } = useAdminKey();
  const [loaded, setLoaded] = useState<RemoteLoaded | null>(null);
  const [pulling, setPulling] = useState(false);
  const [asked, setAsked] = useState(false);
  const [answered, setAnswered] = useState<string[]>([]);
  const [slow, setSlow] = useState(false);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const lastStart = useRef(0);
  // How the last pull was made (signed with the held key, or the unsigned peek): a change of the key (unlocked or locked elsewhere) pulls the other way at once.
  const lastSigned = useRef(false);
  // The latest inputs, read by the timer without restarting it each time the page's machine list is polled.
  const latest = useRef(input);
  latest.current = input;
  const peersKey = input.peers.map((p) => p.uuid).join(',');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (slowTimer.current !== null) {
        clearTimeout(slowTimer.current);
      }
    };
  }, []);

  // `viaExtension`: the person asked for a SIGNED pull and the extension signs (setting ON): one click in its window per machine, never from the timer.
  const pull = useCallback((passphrase: string | null, automatic: boolean, onSigned?: () => void, viaExtension = false): Promise<void> => {
    const { api, selfUuid, peers } = latest.current;
    if (selfUuid === undefined || peers.length === 0 || inFlight.current) {
      return Promise.resolve();
    }
    inFlight.current = true;
    lastStart.current = Date.now();
    if (mounted.current) {
      setPulling(true);
      setAsked(!automatic);
      setAnswered([]);
      setSlow(false);
      slowTimer.current = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    }
    const onPeerDone = (peer: { uuid: string }): void => {
      if (mounted.current) {
        setAnswered((a) => [...a, peer.uuid]);
      }
    };
    const stopSlow = (): void => {
      if (slowTimer.current !== null) {
        clearTimeout(slowTimer.current);
      }
      slowTimer.current = null;
    };
    // The key held in this page signs; a locked key (and no passphrase given) peeks.
    const signed = passphrase !== null || viaExtension || adminKeyHolder.current() !== null;
    lastSigned.current = signed;
    const pulled = signed ? fetchRemoteRequests(api, { selfUuid, peers, passphrase, now: Math.floor(Date.now() / 1000), automatic, onPeerDone, ...(onSigned !== undefined ? { onSigned } : {}) }) : peekRemoteRequests(api, { peers, onPeerDone });
    return pulled.then(
      (outcomes) => {
        stopSlow();
        inFlight.current = false;
        if (mounted.current) {
          setLoaded({ at: Date.now(), outcomes });
          setError(null);
          setPulling(false);
        }
      },
      (e: unknown) => {
        stopSlow();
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
    if (!input.enabled || input.peers.length === 0) {
      return undefined;
    }
    const visible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const tick = (): void => {
      if (visible()) {
        void pull(null, true).catch(() => undefined);
      }
    };
    // Right away, or right after the unlock or the lock (a pull with the passphrase may have just run: it is not repeated), then every 15 s.
    if (lastSigned.current !== unlocked || Date.now() - lastStart.current >= SETTLE_MS) {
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
      const viaExtension = passphrase === null && signerRoute.enabled();
      return new Promise<void>((resolve, reject) => {
        let signed = false;
        pull(passphrase, false, () => {
          signed = true;
          resolve();
        }, viaExtension).then(
          () => resolve(),
          (e: unknown) => {
            // After the signing the failure is the page's (setError in pull): the dialog is gone.
            if (!signed) {
              reject(e);
            }
          },
        ).finally(() => {
          passphrase = '';
        });
      });
    },
    [pull],
  );

  return { loaded, pulling, asked, answered, slow, error, unlocked, refresh, unlockAndPull };
}
