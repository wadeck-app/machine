import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BARRIER_MS, CHECK_MS, CarryScheduler, DOCUMENT_STORED_MIN_MS, PEER_MIN_INTERVAL_MS, WAKE_GAP_MS, type CarryDialOutcome, type CarryScheduleDeps, type CarryTrigger } from './carrySchedule.js';

// carriers.md WP-10 and 2026-12-24_carriers-contact-triggers.md: no periodic job. Triggers: start, wake (clock gap), network change, a document stored at a
// holder, plus a one-shot retry per (peer, document) for deferred refusals only. Fake clock, fake timers, fake dial: nothing here touches a network.

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

interface Timer {
  id: number;
  at: number;
  fn: () => void;
}

function world(input: Omit<Partial<CarryScheduleDeps>, 'peers'> & { peers?: string[]; reachedBefore?: boolean } = {}) {
  const { peers: peerList, reachedBefore, ...over } = input;
  const clock = { t: 10_000_000 };
  const timers = new Map<number, Timer>();
  let next = 1;
  const dials: Array<{ uuid: string; reason: CarryTrigger }> = [];
  const logs: string[] = [];
  const reached: string[] = [];
  const dialable = new Set(peerList ?? [A, B, C]);
  const outcomes = new Map<string, CarryDialOutcome>();
  const signature = { value: 'wifi' };
  const deps: CarryScheduleDeps = {
    now: () => clock.t,
    timer: {
      set: (fn, ms) => {
        const id = next++;
        timers.set(id, { id, at: clock.t + ms, fn });
        return id;
      },
      clear: (h) => void timers.delete(h as number),
    },
    peers: () => (peerList ?? [A, B, C]).map((uuid) => ({ uuid })),
    isDialable: (uuid) => dialable.has(uuid),
    dial: async (uuid, reason) => {
      dials.push({ uuid, reason });
      return outcomes.get(uuid) ?? { reached: true };
    },
    networkSignature: () => signature.value,
    knownPeerReachedBefore: () => reachedBefore ?? false,
    onReached: (uuid) => void reached.push(uuid),
    log: (l) => void logs.push(l),
    ...over,
  };
  const s = new CarryScheduler(deps);
  /** Moves the clock and fires the due timers in order (a timer may arm another). */
  const advance = async (ms: number): Promise<void> => {
    const end = clock.t + ms;
    for (;;) {
      const due = [...timers.values()].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) {
        break;
      }
      timers.delete(due.id);
      clock.t = Math.max(clock.t, due.at);
      due.fn();
      await new Promise<void>((r) => setImmediate(r));
    }
    clock.t = end;
  };
  return { s, clock, timers, dials, logs, reached, dialable, outcomes, signature, advance };
}

describe('CarryScheduler', () => {
  it('start: one round, one dial per trusted peer, sequential', async () => {
    const w = world();
    w.s.start();
    await w.s.idle();
    expect(w.dials.map((d) => d.uuid).sort()).toEqual([A, B, C]);
    expect(w.dials.every((d) => d.reason === 'start')).toBe(true);
    expect(w.reached.sort()).toEqual([A, B, C]);
    w.s.stop();
  });

  it('dials the peers one after the other (never two at once)', async () => {
    let open = 0;
    let peak = 0;
    const w = world({
      dial: async () => {
        open += 1;
        peak = Math.max(peak, open);
        await Promise.resolve();
        open -= 1;
        return { reached: true };
      },
    });
    w.s.start();
    await w.s.idle();
    expect(peak).toBe(1);
    w.s.stop();
  });

  it('recently reached peers first', async () => {
    const w = world({ lastReached: (u) => ({ [A]: 1, [B]: 3, [C]: 2 })[u] });
    w.s.start();
    await w.s.idle();
    expect(w.dials.map((d) => d.uuid)).toEqual([B, C, A]);
    w.s.stop();
  });

  it('no periodic job: hours with no event are zero dials', async () => {
    const w = world();
    w.s.start();
    await w.s.idle();
    w.dials.length = 0;
    await w.advance(6 * 3_600_000);
    expect(w.dials).toEqual([]);
    w.s.stop();
  });

  it('a peer that answered is dialed at most once per 5 minutes across triggers, then again', async () => {
    const w = world();
    w.s.start();
    await w.s.idle();
    w.dials.length = 0;
    w.signature.value = 'ethernet';
    await w.advance(CHECK_MS);
    w.signature.value = 'vpn';
    await w.advance(CHECK_MS);
    expect(w.dials).toEqual([]);
    await w.advance(PEER_MIN_INTERVAL_MS);
    w.signature.value = 'hotspot';
    await w.advance(CHECK_MS);
    expect(w.dials.map((d) => d.reason)).toEqual(['network', 'network', 'network']);
    w.s.stop();
  });

  it('a peer that did not answer is tried again by the next trigger after 30 s (the link may have appeared), the others are not', async () => {
    const w = world();
    w.outcomes.set(B, { reached: false });
    w.s.start();
    await w.s.idle();
    w.dials.length = 0;
    w.signature.value = 'ethernet';
    await w.advance(CHECK_MS);
    expect(w.dials).toEqual([{ uuid: B, reason: 'network' }]);
    w.s.stop();
  });

  it('wake from sleep: a clock gap above the threshold starts a round, a normal tick does not', async () => {
    const w = world();
    w.s.start();
    await w.s.idle();
    w.dials.length = 0;
    await w.advance(PEER_MIN_INTERVAL_MS + CHECK_MS);
    expect(w.dials).toEqual([]);
    // The machine sleeps: the clock jumps, the check timer fires late.
    w.clock.t += WAKE_GAP_MS + 60_000;
    for (const t of w.timers.values()) t.at = w.clock.t;
    await w.advance(0);
    expect(w.dials.map((d) => d.reason)).toEqual(['wake', 'wake', 'wake']);
    w.s.stop();
  });

  it('network change: a different interface signature starts a round, the same one does not', async () => {
    const w = world();
    w.s.start();
    await w.s.idle();
    w.dials.length = 0;
    await w.advance(PEER_MIN_INTERVAL_MS + 3 * CHECK_MS);
    expect(w.dials).toEqual([]);
    w.signature.value = 'hotspot';
    await w.advance(CHECK_MS);
    expect(w.dials.map((d) => d.reason)).toEqual(['network', 'network', 'network']);
    w.s.stop();
  });

  it('a document stored for X: one dial to X at once, to nobody else', async () => {
    const w = world();
    w.s.start();
    await w.s.idle();
    w.dials.length = 0;
    await w.advance(DOCUMENT_STORED_MIN_MS);
    w.s.documentStored(B);
    await w.s.idle();
    expect(w.dials).toEqual([{ uuid: B, reason: 'stored' }]);
    w.s.stop();
  });

  it('a stored document is not held back by the 5 minutes of the round, only by a 30 s flood guard per addressee', async () => {
    const w = world();
    w.s.documentStored(B);
    await w.s.idle();
    w.s.documentStored(B);
    await w.s.idle();
    expect(w.dials).toHaveLength(1);
    await w.advance(DOCUMENT_STORED_MIN_MS);
    w.s.documentStored(B);
    await w.s.idle();
    expect(w.dials).toHaveLength(2);
    w.s.stop();
  });

  it('a revoked or unknown peer is never dialed, by a round, a stored document or a retry', async () => {
    const w = world();
    w.dialable.delete(B);
    w.s.start();
    await w.s.idle();
    w.s.documentStored(B);
    w.s.armRetry(B, 'doc', 1000);
    await w.advance(5000);
    expect(w.dials.map((d) => d.uuid)).not.toContain(B);
    expect(w.dials.map((d) => d.uuid).sort()).toEqual([A, C]);
    w.s.stop();
  });

  it('an unreachable peer is not marked reached and does not stop the round', async () => {
    const w = world();
    w.outcomes.set(B, { reached: false });
    w.s.start();
    await w.s.idle();
    expect(w.dials).toHaveLength(3);
    expect(w.reached.sort()).toEqual([A, C]);
    w.s.stop();
  });

  it('a dial that throws is said ([warn]) and the round goes on', async () => {
    const w = world({
      dial: async (uuid) => {
        if (uuid === A) {
          throw new Error('boom');
        }
        return { reached: true };
      },
    });
    w.s.start();
    await w.s.idle();
    expect(w.logs.find((l) => l.startsWith('[warn]'))).toMatch(/boom/);
    expect(w.reached.sort()).toEqual([B, C]);
    w.s.stop();
  });

  describe('one-shot retry for deferred refusals', () => {
    it('a deferred answer arms one timer that dials that peer once, then nothing more', async () => {
      const w = world();
      w.outcomes.set(A, { reached: true, deferred: [{ id: 'd1', retryAfterMs: 600_000 }] });
      w.s.start();
      await w.s.idle();
      w.dials.length = 0;
      w.outcomes.delete(A);
      await w.advance(599_000);
      expect(w.dials).toEqual([]);
      await w.advance(2000);
      expect(w.dials).toEqual([{ uuid: A, reason: 'retry' }]);
      await w.advance(10 * 3_600_000);
      expect(w.dials).toHaveLength(1);
      w.s.stop();
    });

    it('a second deferral of the same (peer, document) replaces the timer, never adds one', async () => {
      const w = world({ peers: [A] });
      w.s.armRetry(A, 'd1', 600_000);
      w.s.armRetry(A, 'd1', 1_200_000);
      expect(w.timers.size).toBe(1);
      w.s.stop();
    });

    it('an ack cancels the timer', async () => {
      const w = world({ peers: [A] });
      w.s.armRetry(A, 'd1', 600_000);
      w.s.cancelRetry(A, 'd1');
      await w.advance(3_600_000);
      expect(w.dials).toEqual([]);
      w.s.stop();
    });

    it('a dial that reports the document acked cancels its timer', async () => {
      const w = world({ peers: [A] });
      w.s.armRetry(A, 'd1', 900_000);
      w.outcomes.set(A, { reached: true, acked: ['d1'] });
      w.s.documentStored(A);
      await w.s.idle();
      w.dials.length = 0;
      await w.advance(3_600_000);
      expect(w.dials).toEqual([]);
      w.s.stop();
    });

    it('two deferred documents of one peer dial it once when their timers fall together', async () => {
      const w = world({ peers: [A] });
      w.s.armRetry(A, 'd1', 600_000);
      w.s.armRetry(A, 'd2', 600_000);
      await w.advance(601_000);
      expect(w.dials.filter((d) => d.reason === 'retry')).toHaveLength(1);
      w.s.stop();
    });

    it('stop clears every timer', async () => {
      const w = world();
      w.s.start();
      w.s.armRetry(A, 'd1', 600_000);
      w.s.stop();
      expect(w.timers.size).toBe(0);
    });
  });

  describe('start barrier (Q3)', () => {
    it('is open at once when no known peer was reachable last time', async () => {
      const w = world({ reachedBefore: false });
      w.s.start();
      let open = false;
      void w.s.barrier().then(() => (open = true));
      await Promise.resolve();
      await Promise.resolve();
      expect(open).toBe(true);
      w.s.stop();
    });

    it('waits for the first round when a known peer was reachable', async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => (release = r));
      const w = world({
        reachedBefore: true,
        dial: async () => {
          await gate;
          return { reached: true };
        },
      });
      w.s.start();
      let open = false;
      void w.s.barrier().then(() => (open = true));
      await Promise.resolve();
      expect(open).toBe(false);
      release();
      await w.s.idle();
      await Promise.resolve();
      expect(open).toBe(true);
      w.s.stop();
    });

    it('releases after 5 s even when the first round is still running', async () => {
      const w = world({ reachedBefore: true, dial: () => new Promise<CarryDialOutcome>(() => undefined) });
      w.s.start();
      let open = false;
      void w.s.barrier().then(() => (open = true));
      await w.advance(BARRIER_MS - 1);
      expect(open).toBe(false);
      await w.advance(2);
      await Promise.resolve();
      expect(open).toBe(true);
      expect(BARRIER_MS).toBe(5000);
    });

    it('stays shut for nobody when there is no peer at all', async () => {
      const w = world({ reachedBefore: true, peers: [] });
      w.s.start();
      await w.s.idle();
      let open = false;
      void w.s.barrier().then(() => (open = true));
      await Promise.resolve();
      expect(open).toBe(true);
      w.s.stop();
    });
  });

  it('never reaches a wake path: the scheduler and its dial dependencies carry none', () => {
    const source = readFileSync(new URL('./carrySchedule.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/deliveryWake|cliWake|sendWake|WakeOnLan|magic packet/i);
    const w = world();
    expect(Object.keys(w.s)).not.toContain('wake');
    w.s.stop();
  });
});
