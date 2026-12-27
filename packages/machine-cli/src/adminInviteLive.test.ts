import { describe, expect, it } from 'vitest';
import { runAdminInvite, type InviteDeps } from './adminInvite.js';
import type { IntroductionEvent } from './introductionService.js';
import type { CommandContext, Parsed } from './cliTypes.js';

// `machine admin invite`, the lines it prints while it waits (item 9 of the live test): one short timestamped line per event, text for text. NO daemon, NO socket, NO terminal: the daemon answers are scripted.

const hms = (ms: number): string => new Date(ms).toTimeString().slice(0, 8);
const T0 = Date.UTC(2026, 11, 21, 12, 0, 0);
const ev = (seq: number, e: Omit<IntroductionEvent, 'seq' | 'atMs'>): IntroductionEvent => ({ seq, atMs: T0 + seq * 1000, ...e });

async function run(polls: Array<Record<string, unknown>>) {
  const out: string[] = [];
  const err: string[] = [];
  const sinceSeen: unknown[] = [];
  const queue = [...polls];
  const timing = { pollIntervalMs: 1, nowMs: () => T0, sleep: async () => undefined };
  const call = (async (_dir: string, command: string, payload?: unknown) => {
    if (command === 'introductionOpen') {
      return { ok: true, pin: '4821', minutes: 15, expiresAt: 1, addresses: ['192.168.1.20:47921'] };
    }
    if (command === 'introductionStatus') {
      sinceSeen.push(payload);
      return queue.shift() ?? { ok: true, open: false, closedBecause: 'closed' };
    }
    return { ok: true, open: false };
  }) as unknown as NonNullable<InviteDeps['call']>;
  const ctx = {
    args: { json: false, noWait: false, verbose: false } as unknown as Parsed,
    rest: ['invite'],
    io: { stdout: (t: string) => out.push(t), stderr: (t: string) => err.push(t), timing },
    configDir: 'unused',
    env: {},
    fail: (m: string) => {
      throw new Error(m);
    },
    emit: (_v: unknown, text: string) => out.push(text),
  } as unknown as CommandContext;
  const code = await runAdminInvite(ctx, { prompt: async () => '', ask: async () => '' }, { call, fingerprint: () => 'AAAA-BBBB' });
  return { code, out: out.join(''), err: err.join(''), sinceSeen };
}

describe('machine admin invite: the live lines', () => {
  it('one timestamped line per event, in order, with the cursor passed back to the daemon; the window end closes the screen', async () => {
    const r = await run([
      { ok: true, open: true, events: [ev(1, { kind: 'scan', address: '192.168.1.31' }), ev(2, { kind: 'connected', address: '192.168.1.31' })], lastEvent: 2 },
      { ok: true, open: true, events: [ev(3, { kind: 'wrong-pin', address: '192.168.1.31', attempt: 1, cause: 'wrong-pin' }), ev(4, { kind: 'failed', address: '192.168.1.31', attempt: 2, cause: 'timeout' })], lastEvent: 4 },
      { ok: true, open: true, events: [ev(5, { kind: 'accepted', address: '192.168.1.31', name: 'newbox' })], lastEvent: 5 },
      { ok: true, open: false, closedBecause: 'timeout', events: [], lastEvent: 5 },
    ]);
    expect(r.err).toBe('\n  Introduction window open for 15 minutes\n\n      PIN           4821\n      Fingerprint   AAAA-BBBB\n');
    expect(r.out).toBe(
      '\n  On the new machine, run:\n\n      machine join --via 192.168.1.20:47921\n\n  Type the PIN there only if the fingerprint it shows is identical.\n' +
        '\n  Waiting for the new machine...   (Ctrl-C closes the window)\n\n' +
        `  ${hms(T0 + 1000)}   192.168.1.31   looked for this machine on the network\n` +
        `  ${hms(T0 + 2000)}   192.168.1.31   connected\n` +
        `  ${hms(T0 + 3000)}   192.168.1.31   wrong PIN (attempt 1 of 3)\n` +
        `  ${hms(T0 + 4000)}   192.168.1.31   proof failed: no proof within the time limit (attempt 2 of 3)\n` +
        `  ${hms(T0 + 5000)}   192.168.1.31   PIN accepted: newbox\n` +
        '\n  [warn] the window ran out after 15 minutes with no decision: nothing was enrolled. Run `machine admin invite` again when the new machine is ready\n',
    );
    expect(r.sinceSeen).toEqual([{ since: 0 }, { since: 2 }, { since: 4 }, { since: 5 }]);
    expect(r.code).toBe(1);
  });

  it('the cause texts of a failed proof, one per class, never a PIN', async () => {
    const causes = ['old-introduction-version', 'malformed', 'connection-closed'] as const;
    const r = await run([
      { ok: true, open: true, events: causes.map((cause, i) => ev(i + 1, { kind: 'failed', address: '10.0.0.5', attempt: i + 1, cause })), lastEvent: 3 },
      { ok: true, open: false, closedBecause: 'failure-cap', events: [], lastEvent: 3 },
    ]);
    expect(r.out).toContain(`  ${hms(T0 + 1000)}   10.0.0.5   proof failed: the other machine runs an older version of machine (attempt 1 of 3)\n`);
    expect(r.out).toContain(`  ${hms(T0 + 2000)}   10.0.0.5   proof failed: malformed data (attempt 2 of 3)\n`);
    expect(r.out).toContain(`  ${hms(T0 + 3000)}   10.0.0.5   proof failed: connection closed before the proof was complete (attempt 3 of 3)\n`);
  });

  it('a refused connection is a live line naming the reason, with the cure for an already registered machine', async () => {
    const r = await run([
      { ok: true, open: true, events: [ev(1, { kind: 'refused', address: '10.0.0.5', refusal: 'slot-taken' }), ev(2, { kind: 'refused', address: '10.0.0.6', refusal: 'already-registered' })], lastEvent: 2 },
      { ok: true, open: false, closedBecause: 'timeout', events: [], lastEvent: 2 },
    ]);
    expect(r.out).toContain(`  ${hms(T0 + 1000)}   10.0.0.5   refused: another machine holds the only slot of this window\n`);
    expect(r.out).toMatch(/10\.0\.0\.6   refused: this machine is already registered here.*machine admin revoke/);
  });
});
