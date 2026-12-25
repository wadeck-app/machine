import { useCallback, useEffect, useRef, useState } from 'react';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import type { AllowApi } from '../lib/allowFlow.js';
import { fetchRemoteRequests, peekRemoteRequests, reachedBackend, type RemoteOutcome, type RemotePeer } from '../lib/remoteRequestsFlow.js';
import { useAdminKey } from './useAdminKey.js';

/** The page pulls the requests of the other machines this often while it is visible, key locked (peek) or unlocked (signed). A peer answers at most 30 of each per minute. */
export const PULL_EVERY_MS = 15_000;
/** A pull that starts within this time after another one (the unlock pulled with the passphrase, then the holder changed) is not repeated. */
const SETTLE_MS = 5_000;
/** A pull still running after this long is told as slow on the page, naming the peers awaited. */
export const SLOW_AFTER_MS = 5_000;
/** A machine the page knows to be offline is asked by the timer at most this often (an offline machine costs 12 s per attempt); the Refresh button always asks it. */
export const OFFLINE_RETRY_MS = 120_000;

export interface RemoteLoaded {
  /** The latest time any machine answered. */
  at: number;
  /** One outcome per machine the page holds one for, in the order of the machines: each is the last answer of THAT machine (a machine not asked now keeps its previous one). */
  outcomes: RemoteOutcome[];
  /** When each machine (uuid) answered: its rows count down from that moment. */
  atByPeer: Record<string, number>;
}

export interface RemoteRequests {
  loaded: RemoteLoaded | null;
  /** The person asked (Refresh, Unlock) and is waiting: the button shows its loading state. Never true for the timer's pulls. */
  pulling: boolean;
  /** The uuids of the machines whose Retry is running (each reads that machine only; Refresh and the other Retry buttons are not affected). */
  retrying: string[];
  /** Reads ONE machine again (its Retry button). */
  retry: (uuid: string) => void;
  /** Any pull runs, the person's or the timer's (the names of the machines being read). */
  reading: boolean;
  /** The running pull was asked for by the person (Unlock, Refresh), not by the timer: the page then says it is waiting for the peers. */
  asked: boolean;
  /** The uuids of the peers that already answered (or failed) in the latest pull. */
  answered: string[];
  /** The latest pull lasts longer than SLOW_AFTER_MS. */
  slow: boolean;
  /** At least one pull went through to the end: before that the page is on its first read. */
  readOnce: boolean;
  /** Machines known offline that the timer did not ask (Refresh asks them). */
  skipped: RemotePeer[];
  /** The timer holds back: the app-core PIN was never given in this page, and the timer never opens its dialog. `enterPin` does. */
  pinNeeded: boolean;
  enterPin: () => void;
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

interface Held {
  outcome: RemoteOutcome;
  at: number;
  /** When the pull that got it started: an older pull never overwrites a newer answer. */
  startedAt: number;
}

/**
 * The requests of the OTHER machines (decision 74), pulled by this page, never asking for a passphrase from the timer. Pulls at once and every 15 s while the page
 * is visible. With the admin key held in this page (unlocked by the Unlock button, the key chip or an Allow) the request is signed in the browser; with the key
 * LOCKED it is the unsigned `requests-peek` (D-requests-peek): a peer that lists this machine among its notice recipients answers without the admin key, another
 * one refuses with the fix (its line is shown, and the Unlock button offers the signed list).
 *
 * Each machine's answer is merged into `loaded` as soon as it comes (the slowest does not hold the others back) and kept until that machine answers again.
 * The timer's pulls never disable Refresh (`pulling` is the person's wait only) and do not ask a machine known offline more than every OFFLINE_RETRY_MS. The timer
 * never opens the app-core PIN dialog: until a pull went through the PIN, it holds back and `pinNeeded` says so.
 */
export function useRemoteRequests(input: { api: AllowApi; selfUuid: string | undefined; peers: RemotePeer[]; enabled: boolean; offline?: string[] }): RemoteRequests {
  const { unlocked } = useAdminKey();
  const [loaded, setLoaded] = useState<RemoteLoaded | null>(null);
  const [pulling, setPulling] = useState(false);
  const [reading, setReading] = useState(false);
  const [asked, setAsked] = useState(false);
  const [answered, setAnswered] = useState<string[]>([]);
  const [slow, setSlow] = useState(false);
  const [readOnce, setReadOnce] = useState(false);
  const [skipped, setSkipped] = useState<RemotePeer[]>([]);
  const [pinNeeded, setPinNeeded] = useState(false);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One pull of the timer and one of the person may run at the same time: Refresh is never refused because the timer is waiting for a slow machine.
  const inFlightAuto = useRef(false);
  const inFlightAsked = useRef(false);
  // The machines the person is retrying one by one (the Retry of a machine), each with its own read.
  const inFlightOne = useRef(new Set<string>());
  const [retrying, setRetrying] = useState<string[]>([]);
  const running = useRef(0);
  // The latest pull started: only it drives the line (answered, slow).
  const latestRun = useRef(0);
  const held = useRef(new Map<string, Held>());
  const lastDialled = useRef(new Map<string, number>());
  // True once an answer of the module backend proved the app-core PIN was given in this page.
  const tokenSeen = useRef(false);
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

  // `loaded` from what is held, for the machines the page lists now, in their order.
  const publish = useCallback((): void => {
    if (!mounted.current) {
      return;
    }
    const entries = latest.current.peers.flatMap((p) => {
      const h = held.current.get(p.uuid);
      return h === undefined ? [] : [h];
    });
    if (entries.length === 0) {
      return;
    }
    setLoaded({ at: Math.max(...entries.map((h) => h.at)), outcomes: entries.map((h) => h.outcome), atByPeer: Object.fromEntries(entries.map((h) => [h.outcome.peer.uuid, h.at])) });
  }, []);

  const merge = useCallback((outcome: RemoteOutcome, startedAt: number): void => {
    const before = held.current.get(outcome.peer.uuid);
    if (before === undefined || before.startedAt <= startedAt) {
      held.current.set(outcome.peer.uuid, { outcome, at: Date.now(), startedAt });
    }
    if (reachedBackend(outcome)) {
      tokenSeen.current = true;
    }
    publish();
  }, [publish]);

  // `viaExtension`: the person asked for a SIGNED pull and the extension signs (setting ON): one click in its window per machine, never from the timer.
  // `only`: the Retry of ONE machine (MACH-259). It asks that machine alone, has its own busy state (`retrying`) and never touches the state of Refresh or of the timer's pull.
  const pull = useCallback((passphrase: string | null, automatic: boolean, onSigned?: () => void, viaExtension = false, only?: string): Promise<void> => {
    const { api, selfUuid, peers: allPeers, offline = [] } = latest.current;
    const single = only !== undefined;
    const peers = single ? allPeers.filter((p) => p.uuid === only) : allPeers;
    const flag = automatic ? inFlightAuto : inFlightAsked;
    if (selfUuid === undefined || peers.length === 0 || (single ? inFlightOne.current.has(only) : flag.current)) {
      return Promise.resolve();
    }
    const startedAt = Date.now();
    // The timer leaves a machine the page knows offline alone (its attempt takes 12 s) except once in a while; the person's Refresh asks everybody.
    const asking = automatic ? peers.filter((p) => !offline.includes(p.uuid) || startedAt - (lastDialled.current.get(p.uuid) ?? 0) >= OFFLINE_RETRY_MS) : peers;
    if (mounted.current && !single) {
      setSkipped(peers.filter((p) => !asking.includes(p)));
    }
    if (asking.length === 0) {
      return Promise.resolve();
    }
    for (const p of asking) {
      lastDialled.current.set(p.uuid, startedAt);
    }
    if (single) {
      inFlightOne.current.add(only);
      if (mounted.current) {
        setRetrying([...inFlightOne.current]);
      }
      const done = (): void => {
        inFlightOne.current.delete(only);
        if (mounted.current) {
          setRetrying([...inFlightOne.current]);
        }
      };
      const signedOne = adminKeyHolder.current() !== null;
      const one = signedOne ? fetchRemoteRequests(api, { selfUuid, peers: asking, passphrase: null, now: Math.floor(Date.now() / 1000), automatic: false, onPeerDone: (_peer, outcome) => merge(outcome, startedAt) }) : peekRemoteRequests(api, { peers: asking, onPeerDone: (_peer, outcome) => merge(outcome, startedAt) });
      return one.then(
        (outcomes) => {
          for (const o of outcomes) {
            merge(o, startedAt);
          }
          done();
        },
        (e: unknown) => {
          done();
          throw e;
        },
      );
    }
    flag.current = true;
    lastStart.current = startedAt;
    running.current += 1;
    const run = ++latestRun.current;
    const stopSlow = (): void => {
      if (slowTimer.current !== null) {
        clearTimeout(slowTimer.current);
      }
      slowTimer.current = null;
    };
    if (mounted.current) {
      setReading(true);
      if (!automatic) {
        setPulling(true);
      }
      setAsked(!automatic);
      setAnswered([]);
      setSlow(false);
      stopSlow();
      slowTimer.current = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    }
    const onPeerDone = (peer: { uuid: string }, outcome: RemoteOutcome): void => {
      merge(outcome, startedAt);
      if (mounted.current && run === latestRun.current) {
        setAnswered((a) => [...a, peer.uuid]);
      }
    };
    const finish = (): void => {
      flag.current = false;
      running.current -= 1;
      if (run === latestRun.current) {
        stopSlow();
      }
      if (mounted.current) {
        setReading(running.current > 0);
        if (!automatic) {
          setPulling(false);
        }
      }
    };
    // The key held in this page signs; a locked key (and no passphrase given) peeks.
    const signed = passphrase !== null || viaExtension || adminKeyHolder.current() !== null;
    lastSigned.current = signed;
    const pulled = signed ? fetchRemoteRequests(api, { selfUuid, peers: asking, passphrase, now: Math.floor(Date.now() / 1000), automatic, onPeerDone, ...(onSigned !== undefined ? { onSigned } : {}) }) : peekRemoteRequests(api, { peers: asking, onPeerDone });
    return pulled.then(
      (outcomes) => {
        for (const o of outcomes) {
          merge(o, startedAt);
        }
        finish();
        if (mounted.current) {
          setReadOnce(true);
          setError(null);
          setPinNeeded(!tokenSeen.current);
        }
      },
      (e: unknown) => {
        finish();
        if (mounted.current) {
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
  }, [merge]);

  useEffect(() => {
    if (!input.enabled || input.peers.length === 0) {
      return undefined;
    }
    const visible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    // `gated`: a tick of the timer. It never opens the app-core PIN dialog: until an answer of the module backend proved the PIN was given in this page it holds back.
    // (The first pull of the page, and the pull right after an unlock or a lock, are not gated: the person has just acted on the page.)
    const tick = (gated: boolean): void => {
      if (!visible()) {
        return;
      }
      if (gated && !tokenSeen.current) {
        // A pull still running is not "the PIN is missing" yet: the end of that pull says it.
        if (!inFlightAuto.current && !inFlightAsked.current) {
          setPinNeeded(true);
        }
        return;
      }
      void pull(null, true).catch(() => undefined);
    };
    // Right away, or right after the unlock or the lock (a pull with the passphrase may have just run: it is not repeated), then every 15 s.
    if (lastSigned.current !== unlocked || Date.now() - lastStart.current >= SETTLE_MS) {
      tick(false);
    }
    const timer = setInterval(() => tick(true), PULL_EVERY_MS);
    const onVisible = (): void => tick(true);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // `peers` is read through `latest`: only a change of WHICH machines are trusted restarts the pulls.
  }, [input.enabled, unlocked, peersKey, pull]);

  const refresh = useCallback(() => {
    void pull(null, false).catch(() => undefined);
  }, [pull]);

  const retry = useCallback((uuid: string) => {
    void pull(null, false, undefined, false, uuid).catch(() => undefined);
  }, [pull]);

  // The PIN of app-core, on the person's click (never from the timer), then a pull.
  const enterPin = useCallback(() => {
    latest.current.api.elevate().then(
      () => {
        tokenSeen.current = true;
        if (mounted.current) {
          setPinNeeded(false);
          setError(null);
        }
        refresh();
      },
      (e: unknown) => {
        if (mounted.current) {
          setError((e as Error).message);
        }
      },
    );
  }, [refresh]);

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

  return { loaded, pulling, retrying, retry, reading, asked, answered, slow, readOnce, skipped, pinNeeded, enterPin, error, unlocked, refresh, unlockAndPull };
}
