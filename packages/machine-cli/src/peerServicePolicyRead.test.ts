import { randomBytes } from 'node:crypto';
import { MAX_POLICY_READS_PER_MINUTE, applyPolicy, generateSigningKeyPair, keyId, newPolicyRead, signPolicy, signPolicyRead, verifyFetchedBase, type Json, type PolicyBody, type PolicyReadData, type SignedPolicy } from '@wadeck-app/machine-core';
import { connectToPeer } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { startPeerListener, type PeerServiceDeps, type PolicyReadDeps } from './peerService.js';
import { readPolicyOnPeer } from './policyReadRemote.js';

// The `policy-read` frame on the peer service (policy-read-from-target.md): only the admin key reads the signed policy a machine enforces now.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const OTHER = '5e5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

interface Over {
  policyRead?: 'absent';
  auditFails?: boolean;
  readThrows?: boolean;
  data?: Partial<PolicyReadData>;
  noAdminPin?: boolean;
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
  const signed: SignedPolicy = signPolicy(body, admin.privateKeyPkcs8);
  const applied = applyPolicy({ version: 0, highestSeen: 0 }, signed, { adminPublicKey: admin.publicKey, now: now.value, targetUuid: B });
  if (!applied.ok) {
    throw new Error(applied.message);
  }
  const auditCountAtRead: number[] = [];
  const writes: string[] = [];
  const policyRead: PolicyReadDeps = {
    adminPublicKey: () => (over.noAdminPin === true ? undefined : admin.publicKey),
    read: () => {
      auditCountAtRead.push(audit.filter((e) => e['event'] === 'policy-read').length);
      if (over.readThrows === true) {
        throw new Error('policy-deny.json is version 3 but policy-state.json says 5: reinstall the policy');
      }
      return { mode: 'admin', version: 1, highestSeen: 1, document: signed, ...over.data };
    },
  };
  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'b', createdAt: '', identity: b },
    directory: { lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
    policy: () => applied.body,
    usage: { count: () => 0, record: () => undefined },
    audit: {
      write: (e) => {
        if (over.auditFails === true && e['event'] === 'policy-read') {
          throw new Error('disk full');
        }
        audit.push(e);
        writes.push(String(e['event']));
      },
    },
    now: () => now.value,
    run: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 }),
    onProblem: (m) => void problems.push(m),
    ...(over.policyRead === 'absent' ? {} : { policyRead }),
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const exchange = async (frame: unknown): Promise<any> => {
    const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    s.send(frame);
    return await s.next();
  };
  const open = async () => {
    const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    return s;
  };
  const frame = (over2: { key?: Uint8Array; source?: string; target?: string; now?: number } = {}) => {
    const request = signPolicyRead(newPolicyRead({ source: over2.source ?? A, target: over2.target ?? B, now: over2.now ?? now.value }), over2.key ?? admin.privateKeyPkcs8);
    return { type: 'policy-read', request };
  };
  return { audit, problems, now, exchange, open, frame, auditCountAtRead, writes, signed, admin };
}

describe('policy-read on the peer service', () => {
  it('answers the admin-signed request with the policy in force, under the id of the request', async () => {
    const w = await world();
    const f = w.frame();
    const answer = await w.exchange(f);
    expect(answer).toMatchObject({ type: 'policy-read', id: f.request.body.id, mode: 'admin', version: 1, highestSeen: 1 });
    expect(answer.document).toEqual(w.signed);
  });

  it('writes the audit line BEFORE it reads the policy, naming who asked, and nothing else', async () => {
    const w = await world();
    const f = w.frame();
    await w.exchange(f);
    expect(w.auditCountAtRead).toEqual([1]);
    expect(w.audit.find((e) => e['event'] === 'policy-read')).toMatchObject({ source: A, id: f.request.body.id });
    expect(w.writes).toEqual(['policy-read']);
    // The allow list is not copied in the log.
    expect(JSON.stringify(w.audit)).not.toContain('echo listed');
  });

  it('answers mode local without a document', async () => {
    const w = await world({ data: { mode: 'local', version: 7, highestSeen: 7, document: undefined } });
    const answer = await w.exchange(w.frame());
    expect(answer).toMatchObject({ type: 'policy-read', mode: 'local', version: 7 });
    expect(answer).not.toHaveProperty('document');
  });

  it('answers version 0 without a document when nothing was ever applied', async () => {
    const w = await world({ data: { version: 0, highestSeen: 0, document: undefined } });
    const answer = await w.exchange(w.frame());
    expect(answer).toMatchObject({ type: 'policy-read', version: 0 });
    expect(answer).not.toHaveProperty('document');
  });

  it('refuses a request signed by another key, and reads nothing', async () => {
    const w = await world();
    const answer = await w.exchange(w.frame({ key: generateSigningKeyPair().privateKeyPkcs8 }));
    expect(answer).toMatchObject({ type: 'refused', reason: 'bad-signature' });
    expect(w.auditCountAtRead).toEqual([]);
  });

  it('refuses an unsigned or malformed request', async () => {
    const w = await world();
    expect(await w.exchange({ type: 'policy-read' })).toMatchObject({ type: 'refused', reason: 'malformed' });
    expect(await w.exchange({ type: 'policy-read', request: { body: w.frame().request.body } })).toMatchObject({ type: 'refused', reason: 'malformed' });
    expect(w.auditCountAtRead).toEqual([]);
  });

  it('refuses a request for another target, from another source, or expired', async () => {
    const w = await world();
    expect(await w.exchange(w.frame({ target: OTHER }))).toMatchObject({ type: 'refused', reason: 'wrong-target' });
    expect(await w.exchange(w.frame({ source: OTHER }))).toMatchObject({ type: 'refused', reason: 'source-mismatch' });
    expect(await w.exchange(w.frame({ now: w.now.value - 500 }))).toMatchObject({ type: 'refused', reason: 'expired' });
    expect(w.auditCountAtRead).toEqual([]);
  });

  it('refuses the second use of a nonce as a replay', async () => {
    const w = await world();
    const f = w.frame();
    expect(await w.exchange(f)).toMatchObject({ type: 'policy-read' });
    expect(await w.exchange(f)).toMatchObject({ type: 'refused', reason: expect.stringMatching(/replay/) });
  });

  it('rate-limits the 13th request in a minute', async () => {
    const w = await world();
    for (let i = 0; i < MAX_POLICY_READS_PER_MINUTE; i++) expect(await w.exchange(w.frame())).toMatchObject({ type: 'policy-read' });
    expect(await w.exchange(w.frame())).toMatchObject({ type: 'refused', reason: 'rate-limited' });
  });

  it('answers nothing when the audit line cannot be written, and says how to fix it', async () => {
    const w = await world({ auditFails: true });
    const answer = await w.exchange(w.frame());
    expect(answer).toMatchObject({ type: 'refused', reason: 'audit-unavailable' });
    expect(answer.message).toContain('audit log');
    expect(w.auditCountAtRead).toEqual([]);
  });

  it('refuses with the target\'s fix when the policy store is inconsistent', async () => {
    const w = await world({ readThrows: true });
    const answer = await w.exchange(w.frame());
    expect(answer).toMatchObject({ type: 'refused', reason: 'policy-store-inconsistent' });
    expect(answer.message).toContain('reinstall the policy');
    expect(w.problems.join('\n')).toContain('policy-deny.json');
  });

  it('refuses with no-admin when the machine pins no admin key', async () => {
    const w = await world({ noAdminPin: true });
    expect(await w.exchange(w.frame())).toMatchObject({ type: 'refused', reason: 'no-admin' });
  });

  it('is an unknown message on a build without the dependency (an older build)', async () => {
    const w = await world({ policyRead: 'absent' });
    expect(await w.exchange(w.frame())).toMatchObject({ type: 'refused', reason: 'unknown-message' });
  });

  it('end to end: the client reads the policy and verifyFetchedBase accepts it as the base', async () => {
    const w = await world();
    const result = await readPolicyOnPeer(await w.open(), { adminPrivateKeyPkcs8: w.admin.privateKeyPkcs8, source: A, target: B, now: w.now.value });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(verifyFetchedBase(result.answer, { adminPublicKey: w.admin.publicKey, targetUuid: B, targetName: 'b', now: w.now.value })).toMatchObject({ ok: true, version: 1, base: { body: { version: 1 } } });
  });

  it('end to end: an older build is peer-too-old for the client, with the update as the fix', async () => {
    const w = await world({ policyRead: 'absent' });
    const result = await readPolicyOnPeer(await w.open(), { adminPrivateKeyPkcs8: w.admin.privateKeyPkcs8, source: A, target: B, now: w.now.value });
    expect(result).toMatchObject({ ok: false, reason: 'peer-too-old', message: expect.stringContaining('machine cli update') });
  });

  it('end to end: a target that signs with another admin key is refused by the client verification, not by the daemon', async () => {
    const rogue = generateSigningKeyPair();
    const forged = signPolicy({ v: 1, target: B, version: 1, baseVersion: 0, adminKeyId: keyId(rogue.publicKey), issuedAt: 1_800_000_000, notBefore: 1_799_999_000, notAfter: 1_800_100_000, defaults: [], peers: {} }, rogue.privateKeyPkcs8);
    const w = await world({ data: { document: forged } });
    const result = await readPolicyOnPeer(await w.open(), { adminPrivateKeyPkcs8: w.admin.privateKeyPkcs8, source: A, target: B, now: w.now.value });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(verifyFetchedBase(result.answer, { adminPublicKey: w.admin.publicKey, targetUuid: B, targetName: 'b', now: w.now.value })).toMatchObject({ ok: false, reason: 'wrong-admin-key' });
  });
});
