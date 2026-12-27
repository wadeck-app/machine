import type { Json } from '@wadeck-app/machine-core';
import type { WakeIds } from './outboxWake.js';
import { flushAppMessageOutbox, QUEUED_REASONS, type AppMessageSenderDeps, type AppMessageSendResult, type FlushOptions } from './appMessageSend.js';

// The automatic flush of the app-message outbox in the daemon (distributed-mode.md 6.1). The daemon NEVER dials on its own initiative: a flush happens only on
// a contact trigger, as for the carriers (2026-12-24_carriers-contact-triggers.md): the daemon starts, the clock jumped (the machine slept), the network
// interfaces changed, or a registered peer connected to this daemon; plus the retry schedule of the outbox itself (60 s doubling to 1 h per message), checked by
// a cheap local tick that reads one small file and dials only what is due. The CLI (`machine send`) shares the file: every operation re-reads it under a lock.
// Nothing here puts a payload, a key or a passphrase in the log or the audit.

export type FlushTrigger = 'start' | 'wake' | 'network' | 'peer' | 'retry';

export interface WakeForDeliveryResult {
  state: 'awake' | 'woken' | 'not-configured' | 'rate-limited' | 'failed';
  message?: string;
}
/** Optional: asks the machine to be woken (when it does not answer) BEFORE the flusher dials it. The flusher dials whatever the answer is. */
export type WakeForDelivery = (peer: { uuid: string; name: string }) => Promise<WakeForDeliveryResult>;

export interface OutboxFlusherOptions {
  /** The deps of one flush: called for every flush (a fresh view of the outbox file). May throw (a corrupt file): that is one [warn], then the next tick tries again. */
  senderDeps: () => AppMessageSenderDeps;
  nowMs: () => number;
  timer: { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
  /** A string that changes when the network interfaces change (`interfaceSignature`). Absent: no network trigger. */
  interfaces?: () => string;
  log: (line: string) => void;
  /** One line per flush that dialed something: counts only, never a payload. */
  audit?: (entry: Record<string, Json>) => void;
  wakeForDelivery?: WakeForDelivery;
  /** The messages that may wake their addressee (sent with `machine send --wake`), read at every flush. Wake is OPT-IN: absent, or a message not in it, never reaches `wakeForDelivery`. */
  wakeIds?: () => WakeIds;
  /** Called after every flush with the ids still in the outbox (the wake preferences of the others are forgotten). */
  afterFlush?: (live: ReadonlySet<string>) => void;
  /** Tick of the local check, default 30 s. */
  checkMs?: number;
  /** A tick later than this after the previous one means the machine slept, default 90 s. */
  wakeGapMs?: number;
  /** A contact flush skips a message tried less than this long ago, default 30 s. Also the minimum between two flushes for one connecting peer. */
  minIntervalSeconds?: number;
}

export interface OutboxFlusher {
  start(): void;
  stop(): void;
  /** A registered peer connected to (or spoke to) this daemon. Cheap and rate limited per peer: safe to call for every frame. */
  onPeerContact(uuid: string): void;
  /** Resolves when no flush is queued or running (tests and the stop of the daemon). */
  idle(): Promise<void>;
}

export const FLUSH_CHECK_MS = 30_000;
export const FLUSH_WAKE_GAP_MS = 90_000;
export const FLUSH_MIN_INTERVAL_SECONDS = 30;

export function createOutboxFlusher(o: OutboxFlusherOptions): OutboxFlusher {
  const checkMs = o.checkMs ?? FLUSH_CHECK_MS;
  const wakeGapMs = o.wakeGapMs ?? FLUSH_WAKE_GAP_MS;
  const minInterval = o.minIntervalSeconds ?? FLUSH_MIN_INTERVAL_SECONDS;
  let stopped = false;
  let handle: unknown;
  let lastCheck = 0;
  let signature: string | undefined;
  let busy = 0;
  let tail: Promise<void> = Promise.resolve();
  // What was already said, so that a message that waits for hours is one line, not one per tick.
  const said = new Set<string>();
  let lastProblem: string | undefined;
  let lastWakeProblem: string | undefined;
  const lastPeerContact = new Map<string, number>();
  const queued = new Set<string>();

  const say = (key: string, line: string): void => {
    if (said.has(key)) {
      return;
    }
    if (said.size > 500) {
      said.clear();
    }
    said.add(key);
    o.log(line);
  };

  const describe = (r: AppMessageSendResult, trigger: FlushTrigger): void => {
    if (r.state === 'acked') {
      o.log(`outbox: ${r.to} acknowledged ${r.topic} message ${r.id} (${r.status}, after a ${trigger} flush)`);
      return;
    }
    // A machine that is off or silent is the normal case of an outbox: said once per message, never as a warning.
    if (QUEUED_REASONS.includes(r.reason)) {
      say(`${r.id}:${r.reason}`, `outbox: ${r.topic} message ${r.id} for ${r.to} is queued (${r.reason}): it is sent again when that machine answers, at the next start, wake, network change or contact, and on the retry schedule (60 s doubling to 1 h)`);
      return;
    }
    say(`${r.id}:${r.reason}`, `[warn] outbox: ${r.topic} message ${r.id} for ${r.to} is not delivered (${r.reason}): ${r.message}`);
  };

  const run = async (trigger: FlushTrigger, flush: FlushOptions): Promise<void> => {
    if (stopped) {
      return;
    }
    try {
      const deps = o.senderDeps();
      const beforeDial =
        o.wakeForDelivery === undefined
          ? undefined
          : async (uuid: string): Promise<void> => {
              const name = deps.peer(uuid)?.name ?? uuid;
              try {
                const w = await (o.wakeForDelivery as WakeForDelivery)({ uuid, name });
                if (w.state !== 'awake') {
                  o.log(`outbox: wake of ${name} before delivery: ${w.state}${w.message === undefined ? '' : ` (${w.message})`}`);
                }
              } catch (e) {
                // Never a stop: the dial that follows says whether the machine is reachable.
                o.log(`[warn] outbox: the wake of ${name} before delivery failed (${(e as Error).message}); the message is sent anyway and stays queued if ${name} does not answer`);
              }
            };
      // What passed its expiry is a plain line, never a warning: a message sent every cycle (presence) is meant to be dropped when its target is off.
      for (const e of deps.outbox.sweep().expired) {
        o.log(`outbox: ${e.topic} message ${e.id} for ${deps.peer(e.to)?.name ?? e.to} expired before it was delivered (it was not acknowledged within its lifetime; nothing to fix)`);
      }
      const wake = o.wakeIds?.();
      if (wake?.problem !== undefined && wake.problem !== lastWakeProblem) {
        o.log(`[warn] outbox: ${wake.problem}`);
      }
      lastWakeProblem = wake?.problem;
      const needsWake = (entry: { id: string }): boolean => wake !== undefined && wake.ids.has(entry.id);
      const results = await flushAppMessageOutbox(deps, { ...flush, ...(beforeDial === undefined ? {} : { beforeDial }), needsWake });
      o.afterFlush?.(new Set(deps.outbox.list().map((e) => e.id)));
      lastProblem = undefined;
      for (const r of results) describe(r, trigger);
      if (results.length > 0) {
        const acked = results.filter((r) => r.state === 'acked').length;
        o.audit?.({ event: 'app-message-flush', trigger, attempted: results.length, acked, waiting: results.length - acked });
      }
    } catch (e) {
      // The same cause is said once (a corrupt file would otherwise repeat at every tick); it is said again when it changes or after it was fixed.
      const message = (e as Error).message;
      if (message !== lastProblem) {
        o.log(`[warn] outbox: the automatic flush cannot run: ${message}`);
      }
      lastProblem = message;
    }
  };

  const trigger = (kind: FlushTrigger, flush: FlushOptions, key: string): void => {
    if (stopped || queued.has(key)) {
      return;
    }
    queued.add(key);
    busy += 1;
    tail = tail
      .then(() => {
        queued.delete(key);
        return run(kind, flush);
      })
      .catch((e: unknown) => o.log(`[warn] outbox: ${(e as Error).message}`))
      .finally(() => {
        busy -= 1;
      });
  };

  const arm = (): void => {
    handle = o.timer.set(() => {
      handle = undefined;
      if (stopped) {
        return;
      }
      const now = o.nowMs();
      const gap = now - lastCheck;
      lastCheck = now;
      let kind: FlushTrigger = 'retry';
      let current: string | undefined;
      try {
        current = o.interfaces?.();
      } catch (e) {
        o.log(`[warn] outbox: cannot read the network interfaces (${(e as Error).message}): a network change will not trigger a flush`);
      }
      const changed = current !== undefined && signature !== undefined && current !== signature;
      if (current !== undefined) {
        signature = current;
      }
      if (gap > wakeGapMs) {
        kind = 'wake';
      } else if (changed) {
        kind = 'network';
      }
      trigger(kind, kind === 'retry' ? {} : { minIntervalSeconds: minInterval }, kind);
      arm();
    }, checkMs);
  };

  return {
    start: () => {
      if (stopped || handle !== undefined) {
        return;
      }
      lastCheck = o.nowMs();
      try {
        signature = o.interfaces?.();
      } catch {
        // Said at the first tick.
        signature = undefined;
      }
      arm();
      trigger('start', { minIntervalSeconds: minInterval }, 'start');
    },
    stop: () => {
      stopped = true;
      if (handle !== undefined) {
        o.timer.clear(handle);
      }
      handle = undefined;
    },
    onPeerContact: (uuid) => {
      if (stopped) {
        return;
      }
      const now = o.nowMs();
      const last = lastPeerContact.get(uuid);
      if (last !== undefined && now - last < minInterval * 1000) {
        return;
      }
      if (lastPeerContact.size > 256) {
        lastPeerContact.clear();
      }
      lastPeerContact.set(uuid, now);
      trigger('peer', { minIntervalSeconds: minInterval, to: uuid }, `peer:${uuid}`);
    },
    idle: async () => {
      while (busy > 0) await tail;
    },
  };
}
