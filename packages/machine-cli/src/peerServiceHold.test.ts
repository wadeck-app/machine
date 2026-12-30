import { randomBytes } from 'node:crypto';
import { HoldTable, applyPolicy, type MachineEvent, generateSigningKeyPair, keyId, newRequest, signPolicy, signRequest, type Json, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { expectDeclaredPayload } from './machineEventsCheck.testUtil.js';
import { runOnPeer, startPeerListener, type PeerAnswer, type PeerServiceDeps } from './peerService.js';

// Hold of a refused request (hold-for-approval.md): `run` with a wait is kept open on the target until an Allow runs it, a Deny or the deadline refuses it.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

class MemoryUsage {
  readonly counts = new Map<string, number>();
  count(key: string): number {
    return this.counts.get(key) ?? 0;
  }
  record(key: string): void {
    this.counts.set(key, this.count(key) + 1);
  }
}

class MemoryAudit {
  readonly entries: Array<Record<string, Json>> = [];
  write(entry: Record<string, Json>): void {
    this.entries.push(entry);
  }
  events(): string[] {
    return this.entries.map((e) => String(e.event));
  }
}

const okResult = (): RunResult => ({ exitCode: 0, stdout: 'out', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 });

/** Poll until the condition holds: the service answers on its own timers. */
async function until(what: string, condition: () => boolean): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 3000) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function world(over: { holds?: HoldTable; capSeconds?: number; noHolds?: boolean; auditFails?: () => boolean; run?: PeerServiceDeps['run'] } = {}) {
  const admin = generateSigningKeyPair();
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const secret = randomBytes(32);
  const usage = new MemoryUsage();
  const audit = new MemoryAudit();
  const runs: RunOptions[] = [];
  const now = { value: 1_800_000_000 };
  const state = { revoked: false };
  // What the daemon keeps for the Requests page (notice-ends.json) and what it tells the notice recipients, in order.
  const ends: Array<{ id: string; outcome: string; failure?: { reason: string; message: string } }> = [];
  const notified: Array<{ id: string; outcome: string }> = [];
  const helds: unknown[] = [];
  const events: MachineEvent[] = [];
  const refusedNotices: unknown[] = [];
  const table = over.holds ?? new HoldTable();
  let policy: PolicyBody | undefined;
  const setPolicy = (entries: PolicyEntry[]) => {
    const body: PolicyBody = {
      // A renewal generation needs a version 2 body, as the real edit writes it.
      v: entries.some((e) => e.limits?.renewals !== undefined) ? 2 : 1,
      target: B,
      version: (policy?.version ?? 0) + 1,
      baseVersion: policy?.version ?? 0,
      adminKeyId: keyId(admin.publicKey),
      issuedAt: now.value,
      notBefore: now.value - 10,
      notAfter: now.value + 100_000,
      defaults: entries,
      peers: {},
    };
    const applied = applyPolicy({ version: policy?.version ?? 0, highestSeen: policy?.version ?? 0 }, signPolicy(body, admin.privateKeyPkcs8), { adminPublicKey: admin.publicKey, now: now.value, targetUuid: B });
    if (!applied.ok) {
      throw new Error(applied.message);
    }
    policy = applied.body;
  };
  setPolicy([{ shell: SHELL as 'cmd', command: 'echo listed' }]);
  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'b', createdAt: '', identity: b },
    directory: { lookup: (key) => (key === a.publicKey && !state.revoked ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
    policy: () => policy,
    usage,
    audit: {
      write: (e) => {
        if (over.auditFails?.() === true && e.event === 'held') {
          throw new Error('disk full');
        }
        audit.write(e);
      },
    },
    now: () => now.value,
    run:
      over.run ??
      (async (o) => {
        runs.push(o);
        return okResult();
      }),
    notifier: { held: (n) => void helds.push(n), refused: (n) => void refusedNotices.push(n), ended: (id, outcome) => void notified.push({ id, outcome }), whenIdle: async () => undefined, close: () => undefined },
    onProblem: () => undefined,
    events: { emit: (e) => void events.push(e) },
    ...(over.noHolds ? {} : { holds: { table, pollMs: 3, onEnded: (id, outcome, failure) => void ends.push({ id, outcome, ...(failure !== undefined ? { failure } : {}) }),...(over.capSeconds !== undefined ? { capSeconds: over.capSeconds } : {}) } }),
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const connect = async (): Promise<PeerSession> => {
    const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    return s;
  };
  const send = (session: PeerSession, command: string, waitSeconds?: number): string => {
    const body = newRequest({ source: A, target: B, shell: SHELL as 'cmd', command, now: now.value });
    session.send({ type: 'run', request: signRequest(body, a.privateKeyPkcs8), ...(waitSeconds !== undefined ? { waitSeconds } : {}) });
    return body.id;
  };
  return { a, listener, audit, runs, now, state, table, setPolicy, connect, send, usage, ends, notified, helds, refusedNotices, events };
}

const answerOf = async (session: PeerSession): Promise<PeerAnswer> => (await session.next()) as PeerAnswer;

describe('hold of a refused request', () => {
  it('without a wait the refusal is immediate, as before', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later');
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'not-listed' });
    expect(w.table.list()).toHaveLength(0);
    expect(w.audit.events()).toEqual(['refused']);
  });

  it('keeps the request open, lists it as held, then runs it once an Allow matches and answers the normal result', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    expect(w.table.list()[0]).toMatchObject({ id, peer: A, command: 'echo later', waitSeconds: 600 });
    expect(w.audit.entries.find((e) => e.event === 'held')).toMatchObject({ source: A, id, shell: SHELL, command: 'echo later', deadline: w.now.value + 600, waitSeconds: 600 });
    expect(w.runs).toHaveLength(0);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later' }]);
    expect(await answerOf(s)).toMatchObject({ type: 'result', id, exitCode: 0 });
    expect(w.runs).toHaveLength(1);
    expect(w.audit.events()).toEqual(['daemon-started', 'held', 'hold-ended', 'accepted', 'completed']);
    expect(w.audit.entries.find((e) => e.event === 'hold-ended')).toMatchObject({ id, outcome: 'allowed' });
    expect(w.table.list()).toHaveLength(0);
  });

  it('serves the next request of the same session after the hold (the wait for the connection state is handed back)', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later' }]);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    w.send(s, 'echo listed-not-any-more');
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'not-listed' });
  });

  it('an Allow that is a one-call entry runs the held command once', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later', limits: { maxCalls: 1 } }]);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect([...w.usage.counts.values()]).toEqual([1]);
    w.send(s, 'echo later');
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'exhausted' });
    expect(w.runs).toHaveLength(1);
  });

  it('a Deny answers refused: denied at once, with the reason, and runs nothing', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    expect(w.table.deny(id, 'not on a Friday')).toMatchObject({ ok: true });
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', id, reason: 'denied' });
    expect((answer as { message: string }).message).toContain('not on a Friday');
    expect(w.runs).toHaveLength(0);
    expect(w.audit.events()).toEqual(['daemon-started', 'held', 'hold-ended', 'refused']);
    expect(w.audit.entries.find((e) => e.event === 'hold-ended')).toMatchObject({ outcome: 'denied', note: 'not on a Friday' });
    expect(w.audit.entries.find((e) => e.event === 'refused')).toMatchObject({ reason: 'denied' });
  });

  it('a Deny without a reason says that the owner denied it', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.table.deny(id, undefined);
    const answer = (await answerOf(s)) as { message: string };
    expect(answer.message).toMatch(/denied/);
  });

  it('the deadline answers refused: not-listed and names the wait, runs nothing, and the refusal is listed as pending (one refusal)', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.now.value += 600;
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', id, reason: 'not-listed' });
    expect((answer as { message: string }).message).toContain('waited 10m, nobody answered');
    expect(w.runs).toHaveLength(0);
    expect(w.audit.events()).toEqual(['daemon-started', 'held', 'hold-ended', 'refused']);
    expect(w.audit.entries.find((e) => e.event === 'hold-ended')).toMatchObject({ outcome: 'deadline' });
    expect(w.audit.entries.find((e) => e.event === 'refused')).toMatchObject({ reason: 'not-listed', shell: SHELL, command: 'echo later' });
  });

  it('caps a wait above its maximum and says so in the answer', async () => {
    const w = await world({ capSeconds: 120 });
    const s = await w.connect();
    w.send(s, 'echo later', 3600);
    await until('the hold', () => w.table.list().length === 1);
    expect(w.table.list()[0]).toMatchObject({ waitSeconds: 120, requestedSeconds: 3600, capped: true });
    w.now.value += 120;
    const answer = (await answerOf(s)) as { message: string; held?: unknown };
    expect(answer.message).toContain('capped');
    expect(answer.message).toContain('2m');
    expect(answer.held).toEqual({ waitSeconds: 120, requestedSeconds: 3600, capped: true });
  });

  it('drops the hold and audits it when the caller disconnects, and frees the slot', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    s.close();
    await until('the hold to end', () => w.table.list().length === 0);
    expect(w.audit.entries.find((e) => e.event === 'hold-ended')).toMatchObject({ outcome: 'disconnected' });
    expect(w.runs).toHaveLength(0);
  });

  // Report of queue-owner (2026-12-05): held requests ended after about 4 minutes with "the connection ended while the request was waiting", and nothing in the audit said why.
  it('says in the audit line why the connection of a held request ended: the read error when the caller went away', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    s.close();
    await until('the hold to end', () => w.table.list().length === 0);
    const ended = w.audit.entries.find((e) => e.event === 'hold-ended');
    expect(ended).toMatchObject({ outcome: 'disconnected' });
    expect(typeof ended?.['closedBy']).toBe('string');
    expect(String(ended?.['closedBy'])).not.toBe('');
    expect(w.audit.events()).not.toContain('daemon-stopping');
  });

  it('says that the daemon was stopping (and why, and what it cut) when a restart or a stop ends the held requests', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.listener.stopping('update');
    w.listener.close();
    await until('the hold to end', () => w.table.list().length === 0);
    expect(w.audit.entries.find((e) => e.event === 'daemon-stopping')).toMatchObject({ reason: 'update', holds: 1, running: 0 });
    expect(w.audit.entries.find((e) => e.event === 'hold-ended')).toMatchObject({ outcome: 'disconnected', closedBy: 'the daemon was stopping (update)' });
  });

  it('refuses at once, and runs nothing, when the peer is revoked during the hold', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.state.revoked = true;
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later' }]);
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'peer-revoked' });
    expect(w.runs).toHaveLength(0);
    expect(w.audit.entries.find((e) => e.event === 'hold-ended')).toMatchObject({ outcome: 'revoked' });
  });

  it('keeps waiting when a new policy version still does not list the command', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo something else' }]);
    await new Promise((r) => setTimeout(r, 30));
    expect(w.table.list()).toHaveLength(1);
    expect(w.runs).toHaveLength(0);
    w.now.value += 600;
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'not-listed' });
    expect(w.runs).toHaveLength(0);
  });

  it('answers at once, with the shells that match, when a policy installed during the wait lists the command under ANOTHER shell (the caller used the wrong one: no Allow is coming)', async () => {
    const OTHER = SHELL === 'cmd' ? 'sh' : 'cmd';
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: OTHER as 'cmd', command: 'echo later' }]);
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', reason: 'not-listed', id, allowedShells: [OTHER] });
    expect((answer as { message: string }).message).toContain(`--shell ${OTHER}`);
    expect(w.runs).toHaveLength(0);
    expect(w.table.list()).toHaveLength(0);
    expect(w.audit.entries.find((e) => e.event === 'hold-ended')).toMatchObject({ outcome: 'refused', reason: 'not-listed' });
  });

  it('a request whose command is already listed under another shell is not held at all', async () => {
    const OTHER = SHELL === 'cmd' ? 'sh' : 'cmd';
    const w = await world();
    w.setPolicy([{ shell: OTHER as 'cmd', command: 'echo other' }]);
    const s = await w.connect();
    w.send(s, 'echo other', 600);
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'not-listed', allowedShells: [OTHER] });
    expect(w.audit.events()).not.toContain('held');
  });

  it('keeps holding when a policy installed during the wait lists the command with an entry that is already expired (an Allow that is a renewal is still expected)', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later', limits: { expiresAt: w.now.value - 5 } }]);
    await new Promise((r) => setTimeout(r, 40));
    expect(w.table.list()).toHaveLength(1);
    expect(w.runs).toHaveLength(0);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later', limits: { expiresAt: w.now.value + 3600, renewals: 1 } }]);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.runs).toHaveLength(1);
  });

  it('refuses a held request beyond the limit of the peer at once, naming the limit and the requests that fill it', async () => {
    const w = await world({ holds: new HoldTable({ perPeer: 2 }) });
    const s1 = await w.connect();
    const s2 = await w.connect();
    const s3 = await w.connect();
    w.send(s1, 'echo one', 600);
    w.send(s2, 'echo two', 600);
    await until('two holds', () => w.table.list().length === 2);
    w.send(s3, 'echo three', 600);
    const answer = await answerOf(s3);
    expect(answer).toMatchObject({ type: 'refused', reason: 'hold-limit-peer' });
    expect((answer as { message: string }).message).toMatch(/machine hold-limits --per-peer <n>.*echo one.*echo two/s);
    expect(w.table.list()).toHaveLength(2);
    expect(w.runs).toHaveLength(0);
  });

  it('refuses a held request beyond the limit of the machine', async () => {
    const w = await world({ holds: new HoldTable({ perMachine: 1 }) });
    const s1 = await w.connect();
    const s2 = await w.connect();
    w.send(s1, 'echo one', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.send(s2, 'echo two', 600);
    expect(await answerOf(s2)).toMatchObject({ type: 'refused', reason: 'hold-limit-machine' });
  });

  it('a held request counts as one refusal for the session cap: only when it is finally refused', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    expect(w.audit.events().filter((e) => e === 'refused')).toHaveLength(0);
    w.now.value += 600;
    await answerOf(s);
    expect(w.audit.events().filter((e) => e === 'refused')).toHaveLength(1);
  });

  it('refuses the hold when the audit cannot record it (no audit, no hold), and runs nothing', async () => {
    const w = await world({ auditFails: () => true });
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'audit-unavailable' });
    expect(w.table.list()).toHaveLength(0);
  });

  it('refuses a wait that is not a whole number of seconds, naming the field', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 'ten' as unknown as number);
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', reason: 'bad-wait' });
    expect((answer as { message: string }).message).toContain('waitSeconds');
    w.send(s, 'echo later', 0);
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'bad-wait' });
  });

  it('a target without holds answers the refusal at once (an older build, or holds disabled)', async () => {
    const w = await world({ noHolds: true });
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'not-listed' });
  });

  it('a held request does not hold a command that is listed: it runs at once', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo listed', 600);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.table.list()).toHaveLength(0);
    expect(w.audit.events()).toEqual(['accepted', 'completed']);
  });

  it('a second message while a request is held is refused and the hold goes on', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    s.send({ type: 'run', request: {} });
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'unexpected-message' });
    expect(w.table.list()).toHaveLength(1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later' }]);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
  });
});

describe('runOnPeer with a wait', () => {
  const ask = async (w: Awaited<ReturnType<typeof world>>, session: PeerSession, command: string, extra: Partial<Parameters<typeof runOnPeer>[1]> = {}) =>
    runOnPeer(session, { identity: w.a, source: A, target: B, shell: SHELL as 'cmd', command, now: w.now.value, ...extra });

  it('returns the result of a command allowed during the wait', async () => {
    const w = await world();
    const s = await w.connect();
    const pending = ask(w, s, 'echo later', { waitSeconds: 600 });
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later' }]);
    expect(await pending).toMatchObject({ type: 'result', exitCode: 0 });
  });

  it('calls the progress callback with the seconds left while it waits', async () => {
    const w = await world();
    const s = await w.connect();
    const ticks: number[] = [];
    const pending = ask(w, s, 'echo later', { waitSeconds: 600, progress: { everyMs: 15, onTick: (left) => ticks.push(left) } });
    await until('two ticks', () => ticks.length >= 2);
    w.table.deny(w.table.list()[0]!.id, undefined);
    await pending;
    expect(ticks[0]).toBeLessThanOrEqual(600);
    expect(ticks[0]).toBeGreaterThan(590);
    const count = ticks.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(ticks).toHaveLength(count);
  });

  it('names the likely cause when the connection ends while the request is held', async () => {
    const w = await world();
    const s = await w.connect();
    const pending = ask(w, s, 'echo later', { waitSeconds: 600 });
    await until('the hold', () => w.table.list().length === 1);
    s.close();
    await expect(pending).rejects.toThrow(/waiting for approval/);
  });
});

// MACH-289: the end of a hold is told to the queue, once, by the machine that held the request.
describe('machine.request.decided', () => {
  it('is emitted when an Allow released the request, with the peer, the request id and the decision', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    expect(w.events).toEqual([]);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later' }]);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.events).toEqual([{ name: 'machine.request.decided', payload: { machine: B, peer: A, id, decision: 'allowed', version: null, at: '2027-01-15T08:00:00.000Z' } }]);
    expectDeclaredPayload(w.events[0]!);
  });

  it('is emitted with the decision denied when the owner denies, and not for a request refused at once', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo not-held');
    expect(await answerOf(s)).toMatchObject({ type: 'refused' });
    expect(w.events).toEqual([]);
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.table.deny(id, 'no');
    await answerOf(s);
    expect(w.events.map((e) => [e.name, (e.payload as { decision: string; id: string }).decision, (e.payload as { id: string }).id])).toEqual([['machine.request.decided', 'denied', id]]);
  });
});

// The page learns how a hold ended from `onEnded` (this machine) and the notice-end frame (another machine). A released hold whose command then
// cannot start must NOT be announced as released, and the page must get the cause of the refusal.
describe('a held request that is allowed but cannot run', () => {
  const cannotRun = async (): Promise<RunResult> => {
    throw new Error(`shell "sh" is not supported on Windows (bash.exe may be WSL, a different machine state): use "cmd" or "ps" in the policy entry`);
  };

  it('answers cannot-run with the cause, and tells the page that the request was refused after all, with that cause (never "allowed")', async () => {
    const w = await world({ run: cannotRun });
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later' }]);
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', id, reason: 'cannot-run', message: expect.stringMatching(/not supported on Windows.*use "cmd" or "ps"/) });
    expect(w.ends).toEqual([{ id, outcome: 'refused', failure: { reason: 'cannot-run', message: (answer as { message: string }).message } }]);
    expect(w.notified).toEqual([{ id, outcome: 'refused' }]);
    // The audit keeps both facts, in order: the Allow released the hold, then the launch failed.
    expect(w.audit.events()).toEqual(['daemon-started', 'held', 'hold-ended', 'accepted', 'failed']);
  });

  it('a command that starts is announced as allowed when it started, not when it ends', async () => {
    let started: () => void = () => undefined;
    let finish: () => void = () => undefined;
    const w = await world({
      run: async (o) => {
        started = o.onStarted ?? (() => undefined);
        await new Promise<void>((resolve) => (finish = resolve));
        return okResult();
      },
    });
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later' }]);
    await until('the run', () => typeof started === 'function' && w.audit.events().includes('accepted'));
    await new Promise((r) => setTimeout(r, 20));
    expect(w.ends).toEqual([]);
    started();
    expect(w.ends).toEqual([{ id, outcome: 'allowed' }]);
    finish();
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.ends).toEqual([{ id, outcome: 'allowed' }]);
    expect(w.notified).toEqual([{ id, outcome: 'allowed' }]);
  });

  it('a run that never reports a start (a fake, an older exec) is announced as allowed when it ends', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo later' }]);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.ends).toEqual([{ id, outcome: 'allowed' }]);
    expect(w.notified).toEqual([{ id, outcome: 'allowed' }]);
  });
});

// An entry that used up its calls, or expired, behaves like a command that is not allowed: the request is HELD and the Allow of the owner renews the entry.
describe('hold of a request whose entry is exhausted or expired (renewal)', () => {
  const entry = (limits: NonNullable<PolicyEntry['limits']>): PolicyEntry => ({ shell: SHELL as 'cmd', command: 'echo later', limits });

  /** One call used up on a `--times 1` entry. */
  async function exhaustedWorld() {
    const w = await world();
    w.setPolicy([entry({ maxCalls: 1 })]);
    const first = await w.connect();
    w.send(first, 'echo later');
    expect(await answerOf(first)).toMatchObject({ type: 'result' });
    return w;
  }

  it('holds an exhausted request (default wait on): same table, held audit line and notice, each saying it is a renewal of the entry', async () => {
    const w = await exhaustedWorld();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    const renewal = { reason: 'exhausted', entry: 'echo later', typed: false, own: false, maxCalls: 1, used: 1, note: 'entry used 1 of 1 call(s)' };
    expect(w.table.list()[0]).toMatchObject({ id, command: 'echo later', renewal });
    expect(w.audit.entries.find((e) => e.event === 'held')).toMatchObject({ id, shell: SHELL, command: 'echo later', renewal });
    expect(w.helds[0]).toMatchObject({ id, command: 'echo later', renewal });
    expect(w.runs).toHaveLength(1);
  });

  it('the Allow that renews it (same limits, generation 1) releases the held run once, and its counter starts at 0', async () => {
    const w = await exhaustedWorld();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([entry({ maxCalls: 1, renewals: 1 })]);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.runs).toHaveLength(2);
    expect(w.audit.entries.filter((e) => e.event === 'hold-ended').pop()).toMatchObject({ outcome: 'allowed' });
    // Two counters: the old entry (1 used) and the renewed one (1 used by the held run), never a shared one.
    expect([...w.usage.counts.values()].sort()).toEqual([1, 1]);
    // And it is a one-call entry again: the next fresh request without a wait is exhausted once more.
    const t = await w.connect();
    w.send(t, 'echo later');
    expect(await answerOf(t)).toMatchObject({ type: 'refused', reason: 'exhausted' });
  });

  it('an unchanged policy (same entry, nothing renewed) leaves the request held: a new version of the list does not restart a counter', async () => {
    const w = await exhaustedWorld();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([entry({ maxCalls: 1 }), { shell: SHELL as 'cmd', command: 'echo other' }]);
    await new Promise((r) => setTimeout(r, 40));
    expect(w.table.list()).toHaveLength(1);
    expect(w.runs).toHaveLength(1);
  });

  it('holds an expired request, and a renewal with a later date releases it', async () => {
    const w = await world();
    w.setPolicy([entry({ expiresAt: w.now.value - 5 })]);
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    expect(w.table.list()[0]?.renewal).toMatchObject({ reason: 'expired', entry: 'echo later', expiresAt: w.now.value - 5 });
    expect(w.table.list()[0]?.renewal?.note).toMatch(/^expired at 20\d\d-/);
    w.setPolicy([entry({ expiresAt: w.now.value + 3600, renewals: 1 })]);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.runs).toHaveLength(1);
  });

  it('--no-wait (no waitSeconds) still refuses at once and keeps saying exhausted, with the fix; nothing is held', async () => {
    const w = await exhaustedWorld();
    const s = await w.connect();
    w.send(s, 'echo later');
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', reason: 'exhausted' });
    expect((answer as { message: string }).message).toMatch(/reached its limit of 1 call\(s\); ask the admin to renew it/);
    expect(w.audit.events()).not.toContain('held');
    expect((answer as { renewal?: unknown }).renewal).toBeUndefined();
  });

  it('the deadline refuses with the exhausted cause and the wait that was spent', async () => {
    const w = await exhaustedWorld();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.now.value += 601;
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', reason: 'exhausted' });
    expect((answer as { message: string }).message).toMatch(/renew it.*waited 10m, nobody answered/);
    expect(w.audit.entries.filter((e) => e.event === 'hold-ended').pop()).toMatchObject({ outcome: 'deadline' });
  });

  it('a Deny answers denied at once, as for any held request', async () => {
    const w = await exhaustedWorld();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.table.deny(id, 'not today');
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'denied' });
    expect(w.runs).toHaveLength(1);
  });

  it('counts against the same hold limits as a command that is not listed', async () => {
    const w = await world({ holds: new HoldTable({ perPeer: 1 }) });
    w.setPolicy([entry({ expiresAt: w.now.value - 5 })]);
    const s1 = await w.connect();
    const s2 = await w.connect();
    w.send(s1, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.send(s2, 'echo not-listed', 600);
    expect(await answerOf(s2)).toMatchObject({ type: 'refused', reason: 'hold-limit-peer' });
  });

  it('a renewal is never a right by itself: without a signed entry that matches, nothing runs', async () => {
    const w = await exhaustedWorld();
    const s = await w.connect();
    w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([entry({ maxCalls: 1 })]);
    await new Promise((r) => setTimeout(r, 40));
    expect(w.runs).toHaveLength(1);
  });
});

// Decision 123: a command text that no Allow can ever write is refused at once, never held, never announced.
describe('a command that can never be allowed', () => {
  it.each([
    ['with the default wait', 600],
    ['with --no-wait', undefined],
  ])('is refused at once %s: not held, no notice, the caller is told what and where', async (_name, wait) => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, 'echo hello <name> now', wait);
    const answer = (await answerOf(s)) as { type: string; id?: string; reason: string; message: string };
    expect(answer).toMatchObject({ type: 'refused', id, reason: 'cannot-be-allowed' });
    expect(Object.keys(answer).sort()).toEqual(['id', 'message', 'reason', 'type']);
    expect(answer.message).toMatch(/word 3 \(character 12\) "<name>"/);
    expect(answer.message).toMatch(/Nothing was held/);
    expect(w.table.list()).toHaveLength(0);
    expect(w.helds).toHaveLength(0);
    expect(w.refusedNotices).toHaveLength(0);
    expect(w.audit.events()).toEqual(['refused']);
    expect(w.audit.entries[0]).toMatchObject({ event: 'refused', reason: 'cannot-be-allowed', command: 'echo hello <name> now' });
    expect(w.runs).toHaveLength(0);
  });

  it('does not use up a hold slot', async () => {
    const w = await world({ holds: new HoldTable({ perPeer: 1 }) });
    const s1 = await w.connect();
    const s2 = await w.connect();
    w.send(s1, 'echo <x:y', 600);
    expect(await answerOf(s1)).toMatchObject({ reason: 'cannot-be-allowed' });
    w.send(s2, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
  });

  it('a redirection is allowable text (decision 121): still held', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo later 2>&1', 600);
    await until('the hold', () => w.table.list().length === 1);
  });

  it('a command that is already allowed is not looked at: it runs', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo listed', 600);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
  });
});
