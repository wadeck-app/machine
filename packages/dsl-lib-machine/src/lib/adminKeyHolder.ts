import { DEFAULT_KEEP, KEEP_PRESETS, createKeyHolder, formatCountdown, type KeepChoice, type UnlockedAdminKey } from '@wadeck-app/machine-webcrypto';

// The holder of the UNLOCKED admin key (decision 92). One module-level singleton, so the key survives the navigation between the pages of the module (the
// SPA keeps this bundle loaded) and is shared by every signing path: the Allow dialog, the inline Allow, the batch, the remote requests list, the signer.
//
// What it holds: the NON-EXTRACTABLE CryptoKey returned by `unlockAdminKey`, in a variable of this module and nowhere else. Never the passphrase (it only
// goes through the callers' local variables), never localStorage, sessionStorage, IndexedDB, a cookie, `$setVar`, `$publishOutput`, a URL, a prop or an
// Error message. The choice of the duration is memory only too: it is back to 5 minutes after a reload.
//
// The behaviour (idle timeout restarted by a signature, Extend bounded by the longest choice, Lock now, "ask every time", an unlock overtaken by a lock) lives in
// ONE place, machine-webcrypto/src/signer (`createKeyHolder`, `KEEP_PRESETS`), shared with the signer extension; this file only adds the real clock and `pagehide`.
//
// It is wiped (and the key locked) on: `lock()` (the Lock now button), the idle timeout (no signing for the chosen duration), `pagehide` (tab close, reload,
// navigation out of the page). The unmount of a component is NOT a reason to lock.

export type { KeepChoice };
export { DEFAULT_KEEP, formatCountdown };

/** The choices of "Keep unlocked for": minutes as text, or `ask` (keep nothing: the passphrase is asked every time). The shared presets. */
export const KEEP_CHOICES = KEEP_PRESETS;

export interface HolderSnapshot {
  unlocked: boolean;
  /** Epoch milliseconds when the key locks itself if nothing is signed; null when locked. */
  expiresAt: number | null;
  keep: KeepChoice;
}

/** `14:32`: the wall-clock time of an instant, in the language and 12/24 h style of the browser, to the minute (the "Locks at" line of the key chip). */
export function formatClock(epochMs: number): string {
  return new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' }).format(new Date(epochMs));
}

// The globals are read at each call (not captured), so fake timers installed by a test are the ones in force.
const holder = createKeyHolder<UnlockedAdminKey>({
  clock: { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
  // The page offers the presets only: the durations of the user are the extension's.
  customMinutes: () => [],
});

let pageHideRegistered = false;

export const adminKeyHolder = {
  /** The unlocked key, or null when locked, expired or locked from outside. Never extends the idle timeout: `touch()` does, when a signature is made. */
  current: (): UnlockedAdminKey | null => holder.current(),

  /**
   * Keeps `key` for the chosen duration (or `options.ms`). Returns false when nothing is to be kept ("ask every time", or the holder was locked since
   * `options.since`, the `epoch()` read before the unlock started): the key is LOCKED here, the caller must not use it afterwards. A previously held key is locked.
   */
  hold(key: UnlockedAdminKey, options: { ms?: number; since?: number } = {}): boolean {
    const kept = holder.hold(key, options);
    if (kept && !pageHideRegistered && typeof window !== 'undefined') {
      pageHideRegistered = true;
      // Tab close, reload, navigation out of the page: the key goes with it (the module state would die anyway; a page kept in the back-forward cache would not).
      window.addEventListener('pagehide', () => holder.lock());
    }
    return kept;
  },

  /** A signature is made with the held key: the idle timeout restarts from now. */
  touch: (): void => holder.touch(),

  /** Pushes the lock time of the held key forward by `ms`, once (the "Extend" action of the key chip). Never more than the longest choice from now. Nothing while locked. */
  extend: (ms: number): void => holder.extend(ms),

  /** Wipes and locks the key (the Lock now button, the idle timeout, pagehide). */
  lock: (): void => holder.lock(),

  /** The number of locks from outside so far: read it before an unlock, give it back to `hold({ since })`. */
  epoch: (): number => holder.epoch(),

  keepChoice: (): KeepChoice => holder.keepChoice() as KeepChoice,

  /**
   * A duration applies from now to a key already held. "Ask every time" never locks a held key: it keeps its own expiry (a signature no longer pushes it)
   * and the choice applies from the next unlock; "Lock now" is the only immediate lock.
   */
  setKeep: (choice: KeepChoice): void => holder.setKeep(choice),

  snapshot: (): HolderSnapshot => holder.snapshot() as HolderSnapshot,

  subscribe: (listener: () => void): (() => void) => holder.subscribe(listener),

  /** Back to the start state (locked, 5 minutes, no subscriber). For tests. */
  reset: (): void => holder.reset(),
};
