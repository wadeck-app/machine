import { randomBytes } from 'node:crypto';
import { HoldTable, applyPolicy, generateSigningKeyPair, keyId, newRequest, policyBodyVersion, signPolicy, signRequest, type DenyEntry, type Json, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { runOnPeer, startPeerListener, type PeerAnswer, type PeerServiceDeps } from './peerService.js';

// Deny list, stage 2 (deny-list.md section 1 and 4c/4d, DL-6, DL-12): a request that matches a block is refused at once, NEVER held, no notice, no counter.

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

const okResult = (): RunResult => ({ exitCode: 0, stdout: 'out', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 });

async function until(what: string, condition: () => boolean): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 3000) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 2));
  }
}

const exact = (command: string, reason?: string): DenyEntry => ({ shell: SHELL as 'cmd', command, ...(reason === undefined ? {} : { reason }) });

async function world(over: { maxRefusalsPerSession?: number } = {}) {
  const admin = generateSigningKeyPair();
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const secret = randomBytes(32);
  const usage = new MemoryUsage();
  const audit: Array<Record<string, Json>> = [];
  const runs: RunOptions[] = [];
  const now = { value: 1_800_000_000 };
  const helds: unknown[] = [];
  const refusedNotices: unknown[] = [];
  const table = new HoldTable();
  let policy: PolicyBody | undefined;
  const setPolicy = (defaults: PolicyEntry[], deny: DenyEntry[] = []) => {
    const body: PolicyBody = {
      v: policyBodyVersion([defaults], deny),
      target: B,
      version: (policy?.version ?? 0) + 1,
      baseVersion: policy?.version ?? 0,
      adminKeyId: keyId(admin.publicKey),
      issuedAt: now.value,
      notBefore: now.value - 10,
      notAfter: now.value + 100_000,
      defaults,
      peers: {},
      ...(deny.length > 0 ? { deny } : {}),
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
    directory: { lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
    policy: () => policy,
    usage,
    audit: { write: (e) => void audit.push(e) },
    now: () => now.value,
    run: async (o) => {
      runs.push(o);
      return okResult();
    },
    notifier: { held: (n) => void helds.push(n), refused: (n) => void refusedNotices.push(n), ended: () => undefined, whenIdle: async () => undefined, close: () => undefined },
    onProblem: () => undefined,
    ...(over.maxRefusalsPerSession !== undefined ? { maxRefusalsPerSession: over.maxRefusalsPerSession } : {}),
    holds: { table, pollMs: 3, onEnded: () => undefined },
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
  return { audit, runs, table, setPolicy, connect, send, usage, helds, refusedNotices };
}

const answerOf = async (session: PeerSession): Promise<PeerAnswer> => (await session.next()) as PeerAnswer;
// The audit lines without the daemon's own start line.
const events = (w: { audit: Array<Record<string, Json>> }): string[] => w.audit.map((e) => String(e.event)).filter((e) => e !== 'daemon-started');

describe('a request that matches a block (deny-list.md, section 1)', () => {
  it('is refused at once with deny-listed, the message names the entry and the reason, nothing runs and nothing is counted', async () => {
    const w = await world();
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo listed' }], [exact('echo listed', 'never on this box')]);
    const s = await w.connect();
    const id = w.send(s, 'echo listed');
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', id, reason: 'deny-listed' });
    const message = (answer as { message: string }).message;
    expect(message).toContain('echo listed');
    expect(message).toContain('never on this box');
    expect(w.runs).toHaveLength(0);
    expect([...w.usage.counts.values()]).toEqual([]);
  });

  it('is never held even when the caller waits: no hold, no notice to the owner, no hold slot, no Requests row', async () => {
    const w = await world();
    w.setPolicy([], [exact('echo blocked')]);
    const s = await w.connect();
    const id = w.send(s, 'echo blocked', 600);
    expect(await answerOf(s)).toMatchObject({ type: 'refused', id, reason: 'deny-listed' });
    expect(w.table.list()).toHaveLength(0);
    expect(w.helds).toHaveLength(0);
    expect(w.refusedNotices).toHaveLength(0);
    expect(events(w)).toEqual(['refused']);
  });

  it('writes ONE refused audit line with the reason, the entry and the note of the admin, and never a policy or a payload', async () => {
    const w = await world();
    w.setPolicy([], [exact('echo blocked', 'ask the owner')]);
    const s = await w.connect();
    const id = w.send(s, 'echo blocked');
    await answerOf(s);
    const line = w.audit.find((e) => e.event === 'refused');
    expect(line).toMatchObject({ event: 'refused', source: A, id, reason: 'deny-listed', shell: SHELL, command: 'echo blocked', entry: 'echo blocked', note: 'ask the owner' });
    expect(JSON.stringify(line)).not.toContain('defaults');
  });

  it('a block without a reason writes no note', async () => {
    const w = await world();
    w.setPolicy([], [exact('echo blocked')]);
    const s = await w.connect();
    w.send(s, 'echo blocked');
    await answerOf(s);
    const line = w.audit.find((e) => e.event === 'refused') as Record<string, Json>;
    expect(line.entry).toBe('echo blocked');
    expect('note' in line).toBe(false);
  });

  it('a typed block names the template as signed in the audit line', async () => {
    const w = await world();
    w.setPolicy([], [{ shell: SHELL as 'cmd', template: 'echo <w:name>' }]);
    const s = await w.connect();
    w.send(s, 'echo hello');
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'deny-listed' });
    expect(w.audit.find((e) => e.event === 'refused')).toMatchObject({ entry: 'echo <w:name>' });
  });

  it('beats an allow entry of the same command: the allowed command is refused, not run', async () => {
    const w = await world();
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo both' }], [exact('echo both')]);
    const s = await w.connect();
    w.send(s, 'echo both');
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'deny-listed' });
    expect(w.runs).toHaveLength(0);
  });

  it('a block installed while the request is held ends the hold with deny-listed (the 1 s re-check), no notice', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, 'echo later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo listed' }], [exact('echo later', 'changed my mind')]);
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', id, reason: 'deny-listed' });
    expect((answer as { message: string }).message).toContain('changed my mind');
    expect(w.table.list()).toHaveLength(0);
    expect(w.runs).toHaveLength(0);
    expect(w.audit.find((e) => e.event === 'refused')).toMatchObject({ reason: 'deny-listed', entry: 'echo later', note: 'changed my mind' });
    expect(w.refusedNotices).toHaveLength(0);
  });

  it('counts in the refusal cap of the session: a peer that loops on a blocked command gets its session closed', async () => {
    const w = await world({ maxRefusalsPerSession: 1 });
    w.setPolicy([], [exact('echo blocked')]);
    const s = await w.connect();
    w.send(s, 'echo blocked');
    await answerOf(s);
    w.send(s, 'echo blocked');
    await answerOf(s);
    await until('the session-closed line', () => w.audit.some((e) => e.event === 'session-closed'));
    expect(w.audit.find((e) => e.event === 'session-closed')).toMatchObject({ reason: 'too-many-refusals' });
  });

  it('a command that is not blocked is untouched: still allowed, still not-listed', async () => {
    const w = await world();
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo listed' }], [exact('echo blocked')]);
    const s = await w.connect();
    w.send(s, 'echo listed');
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    w.send(s, 'echo other');
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'not-listed' });
  });
});

describe('runOnPeer is not involved: the answer shape is the one of any refusal', () => {
  it('exposes runOnPeer for the caller side (imported so the test fails when the module moves)', () => {
    expect(typeof runOnPeer).toBe('function');
  });
});
