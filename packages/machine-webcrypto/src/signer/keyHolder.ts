import { DEFAULT_KEEP, keepMs, longestKeepMs, type KeepSetting } from './keepTiming.js';

// The holder of ONE unlocked key with the timing of the page holder (dsl-lib-machine adminKeyHolder.ts, decision 92): idle timeout restarted by a signature,
// Extend bounded by the longest choice, Lock now, "ask" keeps nothing, an unlock that was overtaken by a lock is dropped. Same behaviour, with the clock and
// the timers INJECTED (the extension lives in an offscreen document, the tests in node) and the user durations read through `customMinutes`. Pure: no chrome,
// no DOM, no storage, and no memory of the passphrase (it never reaches this file).

export interface HeldKey {
  lock(): void;
  isLocked(): boolean;
}

export interface HolderClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface HolderSnapshot {
  unlocked: boolean;
  /** Epoch milliseconds when the key locks itself if nothing is signed; null when locked. For the popup only: never given to a page (review M4). */
  expiresAt: number | null;
  keep: KeepSetting;
}

export interface KeyHolderDeps {
  clock: HolderClock;
  /** The user durations in force, read at every use (they change in the popup). */
  customMinutes: () => readonly number[];
}

export interface KeyHolder<K extends HeldKey> {
  current(): K | null;
  hold(key: K, options?: { ms?: number; since?: number }): boolean;
  touch(): void;
  extend(ms: number): void;
  lock(): void;
  epoch(): number;
  keepChoice(): KeepSetting;
  setKeep(choice: KeepSetting): void;
  snapshot(): HolderSnapshot;
  subscribe(listener: () => void): () => void;
  /** Back to the start state (locked, the default choice, no listener). For tests. */
  reset(): void;
}

export function createKeyHolder<K extends HeldKey>(deps: KeyHolderDeps): KeyHolder<K> {
  const { clock } = deps;
  let held: K | null = null;
  let idleMs = 0;
  let expiresAt: number | null = null;
  let timer: unknown = null;
  let keep: KeepSetting = DEFAULT_KEEP;
  // True after "ask" was chosen while a key is held: that key keeps its own expiry, the choice applies from the next unlock.
  let finalKey = false;
  let lockEpoch = 0;
  let snap: HolderSnapshot = { unlocked: false, expiresAt: null, keep };
  const listeners = new Set<() => void>();

  const publish = (): void => {
    snap = { unlocked: held !== null, expiresAt, keep };
    for (const l of Array.from(listeners)) l();
  };
  const clearTimer = (): void => {
    if (timer !== null) {
      clock.clearTimeout(timer);
    }
    timer = null;
  };
  const schedule = (): void => {
    clearTimer();
    expiresAt = clock.now() + idleMs;
    timer = clock.setTimeout(() => holder.lock(), idleMs);
  };

  const holder: KeyHolder<K> = {
    current() {
      if (held !== null && held.isLocked()) {
        holder.lock();
      }
      return held;
    },

    hold(key, options = {}) {
      if (options.since !== undefined && options.since !== lockEpoch) {
        key.lock();
        return false;
      }
      let ms: number | null;
      try {
        ms = options.ms ?? keepMs(keep, deps.customMinutes());
      } catch (e) {
        // The key is never left unlocked and unheld.
        key.lock();
        throw e;
      }
      if (held !== null && held !== key) {
        held.lock();
      }
      if (ms === null) {
        key.lock();
        held = null;
        clearTimer();
        expiresAt = null;
        publish();
        return false;
      }
      held = key;
      finalKey = false;
      idleMs = ms;
      schedule();
      publish();
      return true;
    },

    touch() {
      if (held !== null && !finalKey) {
        schedule();
        publish();
      }
    },

    extend(ms) {
      if (!Number.isFinite(ms) || ms <= 0) {
        throw new Error(`extend(ms): the duration must be a positive finite number of milliseconds, got ${String(ms)}`);
      }
      if (held === null || expiresAt === null) {
        return;
      }
      clearTimer();
      expiresAt = Math.min(expiresAt + ms, clock.now() + longestKeepMs(deps.customMinutes()));
      timer = clock.setTimeout(() => holder.lock(), expiresAt - clock.now());
      publish();
    },

    lock() {
      lockEpoch++;
      const key = held;
      held = null;
      finalKey = false;
      expiresAt = null;
      clearTimer();
      key?.lock();
      publish();
    },

    epoch: () => lockEpoch,
    keepChoice: () => keep,

    setKeep(choice) {
      const ms = keepMs(choice, deps.customMinutes());
      keep = choice;
      if (held !== null) {
        if (ms === null) {
          finalKey = true;
        } else {
          finalKey = false;
          idleMs = ms;
          schedule();
        }
      }
      publish();
    },

    snapshot: () => snap,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    reset() {
      holder.lock();
      keep = DEFAULT_KEEP;
      listeners.clear();
      publish();
    },
  };
  return holder;
}
