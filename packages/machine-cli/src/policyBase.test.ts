import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signPolicy, type PolicyReadAnswer, type SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { readMachine } from './identity.js';
import { readPeerMode } from './peerModes.js';
import { fetchVerifiedBase } from './policyBase.js';
import { policiesDir, policyPendingFile, policyRecordFile, readPendingPolicy, readPolicyRecord, recordPending, takeRecordNotices } from './policyRecord.js';
import type { ReadPolicyResult } from './policyReadRemote.js';
import { provision } from './testing.js';

// MACH-174, `fetchVerifiedBase` (policy-read-from-target.md sections 2 and 3): the read replaces "the last policy recorded here" as the base. No relay, no daemon:
// the exchange is an injected function that returns the answer, the machines are folders in a temp dir.

const now = 1_800_000_000;
let root: string;
let a: string;
let b: string;
let uuid: string;
let pk: string;
let privateKey: Uint8Array;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-policybase-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  const passphrase = await provision(root, a, b, [{ shell: 'sh', command: 'echo one' }]);
  uuid = readMachine(b).uuid;
  pk = readAdminPin(a).adminPublicKey;
  privateKey = (await unlockAdminKey(a, async () => passphrase)).privateKeyPkcs8;
  takeRecordNotices();
  template = cacheDoc().body;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const cacheDoc = (): SignedPolicy => readPolicyRecord(a, uuid, pk) as SignedPolicy;
let template: SignedPolicy['body'];
/** The first policy re-signed at another version (the target's policy "moved" without this machine knowing). */
const atVersion = (version: number, command = 'echo moved'): SignedPolicy => {
  const body = { ...template, version, baseVersion: version - 1, defaults: [{ shell: 'sh', command }] } as SignedPolicy['body'];
  return signPolicy(body, privateKey);
};
const answer = (over: Partial<PolicyReadAnswer>): ReadPolicyResult => ({ ok: true, answer: { type: 'policy-read', id: 'x', now, mode: 'admin', version: 0, highestSeen: 0, ...over } });
const fetchWith = (result: ReadPolicyResult) => fetchVerifiedBase(a, { target: { uuid, name: 'laptop' }, adminPublicKey: pk, now, read: async () => result });
const files = (): string[] => readdirSync(policiesDir(a));

describe('fetchVerifiedBase', () => {
  it('a verified higher version is the base and replaces the cache atomically', async () => {
    const fetched = atVersion(55);
    const r = await fetchWith(answer({ version: 55, highestSeen: 55, document: fetched }));
    expect(r).toMatchObject({ ok: true, version: 55, cache: { before: 1, change: 'replaced', archived: [] } });
    expect(r.ok && r.base?.body.version).toBe(55);
    expect(cacheDoc().body.version).toBe(55);
  });

  it('the same document as the cache changes nothing', async () => {
    const same = cacheDoc();
    const before = readFileSync(policyRecordFile(a, uuid), 'utf8');
    const r = await fetchWith(answer({ version: 1, highestSeen: 1, document: same }));
    expect(r).toMatchObject({ ok: true, version: 1, cache: { before: 1, change: 'none' } });
    expect(readFileSync(policyRecordFile(a, uuid), 'utf8')).toBe(before);
  });

  it('a target with no policy (version 0) is a base of nothing, and an older answer than the cache is a warning that keeps the cache', async () => {
    const r = await fetchWith(answer({ version: 0 }));
    expect(r).toMatchObject({ ok: true, version: 0, base: undefined, cache: { before: 1, change: 'kept' } });
    expect(r.ok && r.warnings.join('\n')).toMatch(/older than the version 1/);
    expect(cacheDoc().body.version).toBe(1);
  });

  it('no cache and no policy on the target: version 0 without a warning', async () => {
    rmSync(policyRecordFile(a, uuid));
    rmSync(join(policiesDir(a), `${uuid}.confirmed.json`));
    const r = await fetchWith(answer({ version: 0 }));
    expect(r).toMatchObject({ ok: true, version: 0, base: undefined, cache: { before: undefined, change: 'none' }, warnings: [] });
  });

  it('the yoga6 case: a legacy record v4 never confirmed, the target is at 55: v4 is moved aside (kept), the cache is the fetched 55, no hand deletion', async () => {
    // What the old code left: a signed v4 as the record, no acknowledgement mark, no audit line.
    const legacy = atVersion(4, 'echo legacy');
    writeFileSync(policyRecordFile(a, uuid), `${JSON.stringify(legacy)}\n`);
    rmSync(join(policiesDir(a), `${uuid}.confirmed.json`));
    const r = await fetchWith(answer({ version: 55, highestSeen: 55, document: atVersion(55) }));
    expect(r).toMatchObject({ ok: true, version: 55, cache: { before: undefined, change: 'created' }, pending: { version: 4, outcome: 'superseded' } });
    expect(cacheDoc().body.version).toBe(55);
    expect(readPendingPolicy(a, uuid, pk)).toBeUndefined();
    const kept = files().filter((f) => f.includes('archived-v4'));
    expect(kept).toHaveLength(1);
    expect((JSON.parse(readFileSync(join(policiesDir(a), kept[0] as string), 'utf8')) as SignedPolicy).body.version).toBe(4);
    // The "build on version 0" sentence of the old migration is not said after a read.
    expect(r.ok && r.warnings.join('\n')).toMatch(/never confirmed installed/);
    expect(r.ok && r.warnings.join('\n')).not.toMatch(/builds on version 0/);
  });

  it('a pending document that the target now holds is installed, not superseded, and nothing is archived', async () => {
    const mine = atVersion(2, 'echo mine');
    recordPending(a, mine);
    const r = await fetchWith(answer({ version: 2, highestSeen: 2, document: mine }));
    expect(r).toMatchObject({ ok: true, pending: { version: 2, outcome: 'installed' }, cache: { change: 'replaced', archived: [] } });
    expect(existsSync(policyPendingFile(a, uuid))).toBe(false);
    expect(files().some((f) => f.includes('archived'))).toBe(false);
  });

  it('a damaged cache is a warning, is moved aside (not deleted) and replaced by the fetched policy', async () => {
    writeFileSync(policyRecordFile(a, uuid), '{ not json');
    const r = await fetchWith(answer({ version: 3, highestSeen: 3, document: atVersion(3) }));
    expect(r).toMatchObject({ ok: true, version: 3 });
    expect(r.ok && r.warnings.join('\n')).toMatch(/unusable and was ignored/);
    expect(r.ok && r.cache.archived).toHaveLength(1);
    expect(readFileSync((r.ok ? r.cache.archived[0] : '') as string, 'utf8')).toBe('{ not json');
    expect(cacheDoc().body.version).toBe(3);
  });

  it('a target in mode local is refused with the fix, its mode is remembered and the cache is untouched', async () => {
    const r = await fetchWith(answer({ mode: 'local', version: 2, highestSeen: 2 }));
    expect(r).toMatchObject({ ok: false, reason: 'mode-local' });
    expect(!r.ok && r.message).toMatch(/machine policy delegate/);
    expect(readPeerMode(a, uuid).known?.mode).toBe('local');
    expect(cacheDoc().body.version).toBe(1);
  });

  it('a document signed by another key, a target restored from an older copy: refused, nothing written', async () => {
    const forged = { ...atVersion(9), signature: atVersion(9, 'echo other').signature };
    const bad = await fetchWith(answer({ version: 9, highestSeen: 9, document: forged }));
    expect(bad).toMatchObject({ ok: false, reason: 'bad-signature' });
    const restored = await fetchWith(answer({ version: 9, highestSeen: 12, document: atVersion(9) }));
    expect(restored).toMatchObject({ ok: false, reason: 'restored-target' });
    expect(cacheDoc().body.version).toBe(1);
    expect(files().some((f) => f.includes('archived'))).toBe(false);
  });

  it('an old build (peer-too-old) or an unreachable read fails with the cause and the next step, never a fallback to the cache', async () => {
    const r = await fetchWith({ ok: false, reason: 'peer-too-old', message: 'update it with `machine cli update` on that machine, then retry. Nothing was signed' });
    expect(r).toMatchObject({ ok: false, reason: 'peer-too-old' });
    expect(!r.ok && r.message).toMatch(/laptop.*machine cli update/);
    expect(cacheDoc().body.version).toBe(1);
  });
});
