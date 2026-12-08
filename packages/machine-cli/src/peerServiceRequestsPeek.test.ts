import { randomBytes, randomUUID } from 'node:crypto';
import { MAX_REQUESTS_PEEKS_PER_MINUTE, applyPolicy, buildRequestsPeek, generateSigningKeyPair, keyId, signPolicy, type Json, type PolicyBody } from '@wadeck-app/machine-core';
import { connectToPeer } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { startPeerListener, type PeerServiceDeps, type RequestsListDeps } from './peerService.js';

// The `requests-peek` frame on the peer service (D-requests-peek): a machine of the signed notice-recipients list reads the requests WITHOUT the admin key.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const OTHER = '5e5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

interface Over {
  recipients?: (() => string[] | undefined) | 'absent';
  requests?: 'absent';
  auditFails?: boolean;
  listThrows?: boolean;
}

async function world(over: Over = {}) {
  const admin = generateSigningKeyPair();
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const secret = randomBytes(32);
  const audit: Array<Record<string, Json>> = [];
  const problems: string[] = [];
  const now = { value: 1_800_000_000 };
  const body: PolicyBody = { v: 1, target: B, version: 1, baseVersion: 0, adminKeyId: keyId(admin.publicKey), issuedAt: now.value, notBefore: now.value - 10, notAfter: now.value + 100_000, defaults: [{ shell: SHELL as 'cmd', command: 'echo listed' }], peers: {} };
  const applied = applyPolicy({ version: 0, highestSeen: 0 }, signPolicy(body, admin.privateKeyPkcs8), { adminPublicKey: admin.publicKey, now: now.value, targetUuid: B });
  if (!applied.ok) {
    throw new Error(applied.message);
  }
  // What the policy file looked like when the log was read: the audit line must already be there.
  const auditCountAtRead: number[] = [];
  const writes: string[] = [];
  const requests: RequestsListDeps = {
    adminPublicKey: () => admin.publicKey,
    list: () => {
      auditCountAtRead.push(audit.filter((e) => e['event'] === 'requests-peek').length);
      if (over.listThrows === true) {
        throw new Error('cannot list the requests: audit.log is damaged');
      }
      return { machine: { uuid: B, name: 'b' }, policyMode: 'admin', chain: { ok: true }, pendingTotal: 1, allowedNow: 0, waiting: [], pending: [{ peer: A, peerName: 'a', shell: SHELL, command: 'echo secret-looking', count: 2, firstSeen: now.value - 5, lastSeen: now.value - 1, reason: 'not-allowed' }] };
    },
    ...(over.recipients === 'absent' ? {} : { recipients: over.recipients ?? (() => [A]) }),
  };
  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'b', createdAt: '', identity: b },
    directory: { lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
    policy: () => applied.body,
    usage: { count: () => 0, record: () => undefined },
    audit: {
      write: (e) => {
        if (over.auditFails === true && e['event'] === 'requests-peek') {
          throw new Error('disk full');
        }
        audit.push(e);
        writes.push(String(e['event']));
      },
    },
    now: () => now.value,
    run: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 }),
    onProblem: (m) => void problems.push(m),
    ...(over.requests === 'absent' ? {} : { requests }),
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const session = async () => {
    const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    return s;
  };
  const exchange = async (frame: unknown): Promise<any> => {
    const s = await session();
    s.send(frame);
    return await s.next();
  };
  return { audit, problems, now, exchange, session, auditCountAtRead, writes };
}

describe('requests-peek: a notice recipient reads the requests without the admin key', () => {
  it('answers a recipient with the SAME answer shape as requests-list, under the id of the frame', async () => {
    const w = await world();
    const frame = buildRequestsPeek({ limit: 20 });
    const answer = await w.exchange(frame);
    expect(answer).toMatchObject({ type: 'requests-list', id: frame.id, machine: { uuid: B, name: 'b' }, policyMode: 'admin', pendingTotal: 1, truncated: false });
    expect(answer.pending).toHaveLength(1);
  });

  it('writes the audit line BEFORE it reads the log, naming who asked', async () => {
    const w = await world();
    const frame = buildRequestsPeek({ limit: 7 });
    await w.exchange(frame);
    expect(w.auditCountAtRead).toEqual([1]);
    expect(w.audit.find((e) => e['event'] === 'requests-peek')).toMatchObject({ source: A, id: frame.id, limit: 7 });
    // The commands are already in the log: the line holds none of them.
    expect(JSON.stringify(w.audit)).not.toContain('secret-looking');
  });

  it('writes nothing else: no hold, no set, no policy change (read-only)', async () => {
    const w = await world();
    await w.exchange(buildRequestsPeek({ limit: 5 }));
    expect(w.writes).toEqual(['requests-peek']);
  });

  it('refuses a registered peer that is not a recipient, with the fix, and reads nothing', async () => {
    const w = await world({ recipients: () => [OTHER] });
    const answer = await w.exchange(buildRequestsPeek({ limit: 5 }));
    expect(answer).toMatchObject({ type: 'refused', reason: 'not-a-recipient', message: expect.stringContaining('machine admin notify-to') });
    expect(w.auditCountAtRead).toEqual([]);
  });

  it('refuses when this machine holds no recipients list', async () => {
    const w = await world({ recipients: () => undefined });
    expect(await w.exchange(buildRequestsPeek({ limit: 5 }))).toMatchObject({ type: 'refused', reason: 'not-a-recipient' });
    expect(w.auditCountAtRead).toEqual([]);
  });

  it('refuses loudly when the list cannot be read, and tells the daemon log', async () => {
    const w = await world({
      recipients: () => {
        throw new Error('notice-recipients.json is damaged');
      },
    });
    const answer = await w.exchange(buildRequestsPeek({ limit: 5 }));
    expect(answer).toMatchObject({ type: 'refused', reason: 'recipients-unreadable', message: expect.stringContaining('notice-recipients.json is damaged') });
    expect(w.problems.join('\n')).toContain('notice-recipients.json is damaged');
  });

  it('is an unknown message when the daemon has no recipients wiring (as an older build)', async () => {
    const w = await world({ recipients: 'absent' });
    expect(await w.exchange(buildRequestsPeek({ limit: 5 }))).toMatchObject({ type: 'refused', reason: 'unknown-message' });
  });

  it('is an unknown message when the daemon has no requests exchange at all', async () => {
    const w = await world({ requests: 'absent' });
    expect(await w.exchange(buildRequestsPeek({ limit: 5 }))).toMatchObject({ type: 'refused', reason: 'unknown-message' });
  });

  it('refuses a malformed frame (unknown field, bad limit) naming the frame', async () => {
    const w = await world();
    const answer = await w.exchange({ type: 'requests-peek', id: randomUUID(), limit: 5, request: {} });
    expect(answer).toMatchObject({ type: 'refused', reason: 'bad-requests-peek', message: expect.stringContaining('requests-peek') });
    expect(await w.exchange({ type: 'requests-peek', id: randomUUID(), limit: 0 })).toMatchObject({ type: 'refused', reason: 'bad-requests-peek' });
    expect(w.auditCountAtRead).toEqual([]);
  });

  it('refuses the same frame sent twice (replay)', async () => {
    const w = await world();
    const frame = buildRequestsPeek({ limit: 5 });
    const s = await w.session();
    s.send(frame);
    expect(await s.next()).toMatchObject({ type: 'requests-list' });
    s.send(frame);
    expect(await s.next()).toMatchObject({ type: 'refused', reason: 'replay' });
    expect(w.auditCountAtRead).toEqual([1]);
  });

  it('rate limits a peer, with the wait to apply, before it reads anything more', async () => {
    const w = await world();
    const s = await w.session();
    for (let i = 0; i < MAX_REQUESTS_PEEKS_PER_MINUTE; i++) {
      s.send(buildRequestsPeek({ limit: 1 }));
      expect(await s.next()).toMatchObject({ type: 'requests-list' });
    }
    s.send(buildRequestsPeek({ limit: 1 }));
    expect(await s.next()).toMatchObject({ type: 'refused', reason: 'rate-limited', message: expect.stringContaining('retry in a minute') });
    expect(w.auditCountAtRead).toHaveLength(MAX_REQUESTS_PEEKS_PER_MINUTE);
  });

  it('sends nothing when the audit line cannot be written, and says how to fix it', async () => {
    const w = await world({ auditFails: true });
    const answer = await w.exchange(buildRequestsPeek({ limit: 5 }));
    expect(answer).toMatchObject({ type: 'refused', reason: 'audit-unavailable', message: expect.stringContaining('audit log') });
    expect(w.auditCountAtRead).toEqual([]);
  });

  it('refuses loudly, with the cause, when the log cannot be read', async () => {
    const w = await world({ listThrows: true });
    expect(await w.exchange(buildRequestsPeek({ limit: 5 }))).toMatchObject({ type: 'refused', reason: 'cannot-list', message: expect.stringContaining('audit.log is damaged') });
  });
});
