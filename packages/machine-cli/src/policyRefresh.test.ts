import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signPolicy, verifyPolicyRead, type SignedPolicy } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { readMachine } from './identity.js';
import { refreshLines, refreshPolicyOf, unreachableFix, type SessionRunner } from './policyRefresh.js';
import { policiesDir, policyRecordFile, readPolicyRecord, takeRecordNotices } from './policyRecord.js';
import { cli, provision } from './testing.js';

// `machine admin policy refresh <machine>` (MACH-174): probe BEFORE the passphrase, ONE unlock, a signed policy-read, the verified policy replaces the copy. The
// connection is an injected runner whose sessions answer like a peer service (the real exchange is in peerServicePolicyRead.test.ts).

const now = 1_800_000_000;
let root: string;
let a: string;
let b: string;
let passphrase: string;
let uuid: string;
let selfUuid: string;
let template: SignedPolicy['body'];
let privateKey: Uint8Array;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-policyrefresh-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: 'sh', command: 'echo one' }]);
  uuid = readMachine(b).uuid;
  selfUuid = readMachine(a).uuid;
  takeRecordNotices();
  template = (readPolicyRecord(a, uuid, readAdminPin(a).adminPublicKey) as SignedPolicy).body;
  privateKey = (await unlockAdminKey(a, async () => passphrase)).privateKeyPkcs8;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const atVersion = (version: number): SignedPolicy => signPolicy({ ...template, version, baseVersion: version - 1, defaults: [{ shell: 'sh', command: 'echo moved' }] } as SignedPolicy['body'], privateKey);

interface Peer {
  runner: SessionRunner;
  sessions: number;
  frames: any[];
}
/** A peer that answers `policy-read` with `reply(frame)`; `online: false` cannot be reached. */
function peer(reply: (frame: any) => unknown, online = true): Peer {
  const state: Peer = {
    sessions: 0,
    frames: [],
    runner: async (use) => {
      state.sessions += 1;
      if (!online) return { ok: false, error: 'connect timed out' };
      let pending: unknown;
      const session = {
        send: (frame: any) => {
          state.frames.push(frame);
          pending = reply(frame);
        },
        next: async () => pending,
      } as unknown as PeerSession;
      return { ok: true, value: await use(session) };
    },
  };
  return state;
}
const answerOf = (over: Record<string, unknown>) => (frame: any) => ({ type: 'policy-read', id: frame.request.body.id, now, mode: 'admin', version: 0, highestSeen: 0, ...over });

function refresh(p: Peer, prompts: string[] = [], dir = a) {
  return refreshPolicyOf(dir, {
    target: { uuid, name: 'laptop' },
    selfUuid,
    prompt: async (label) => (prompts.push(label), passphrase),
    say: () => undefined,
    now: () => now,
    withSession: p.runner,
  });
}

describe('machine admin policy refresh', () => {
  it('an unreachable machine is refused BEFORE the passphrase, with the machine named and the next step', async () => {
    const prompts: string[] = [];
    const p = peer(() => undefined, false);
    const r = await refresh(p, prompts);
    expect(prompts).toEqual([]);
    expect(r).toMatchObject({ kind: 'failed', reason: 'unreachable', fix: unreachableFix('laptop') });
    expect(r.kind === 'failed' && r.cause).toMatch(/laptop cannot be reached \(connect timed out\)/);
    expect(unreachableFix('laptop')).toMatch(/machine wake laptop.*Nothing was signed/);
  });

  it('one passphrase serves the whole refresh; the read is signed by the admin key for that machine over this connection', async () => {
    const prompts: string[] = [];
    const p = peer(answerOf({ version: 55, highestSeen: 55, document: atVersion(55) }));
    const r = await refresh(p, prompts);
    expect(r.kind).toBe('refreshed');
    expect(prompts).toHaveLength(1);
    // One probe connection, one reading connection.
    expect([p.sessions, p.frames.length]).toEqual([2, 1]);
    expect(p.frames[0]).toMatchObject({ type: 'policy-read' });
    expect(verifyPolicyRead(p.frames[0].request, { adminPublicKey: readAdminPin(a).adminPublicKey, selfUuid: uuid, peerUuid: selfUuid, now })).toMatchObject({ ok: true });
  });

  it('the yoga6 repair: a legacy record v4, the machine is at 55: the copy becomes 55, v4 is kept aside, the lines say so', async () => {
    writeFileSync(policyRecordFile(a, uuid), `${JSON.stringify(atVersion(4))}\n`);
    rmSync(join(policiesDir(a), `${uuid}.confirmed.json`));
    const r = await refresh(peer(answerOf({ version: 55, highestSeen: 55, document: atVersion(55) })));
    expect(r.kind).toBe('refreshed');
    expect(readPolicyRecord(a, uuid, readAdminPin(a).adminPublicKey)?.body.version).toBe(55);
    expect(readdirSync(policiesDir(a)).some((f) => f.includes('archived-v4'))).toBe(true);
    const lines = r.kind === 'refreshed' ? refreshLines('laptop', r.outcome, now).join('\n') : '';
    expect(lines).toMatch(/laptop enforces policy version 55 \(1 default entry\)/);
    expect(lines).toMatch(/the copy held here: none before, now version 55/);
    expect(lines).toMatch(/the policy version 4 signed here is not the one laptop holds/);
    expect(lines).toMatch(/moved aside, not deleted: .*archived-v4/);
  });

  it('an unchanged machine says nothing changed; a machine with no policy says the next change starts from nothing', async () => {
    const same = await refresh(peer(answerOf({ version: 1, highestSeen: 1, document: readPolicyRecord(a, uuid, readAdminPin(a).adminPublicKey) })));
    expect(same.kind === 'refreshed' && refreshLines('laptop', same.outcome, now).join('\n')).toMatch(/already is version 1: nothing changed/);
    const none = await refresh(peer(answerOf({ version: 0 })));
    const text = none.kind === 'refreshed' ? refreshLines('laptop', none.outcome, now).join('\n') : '';
    expect(text).toMatch(/has no policy yet \(version 0\)/);
    expect(text).toMatch(/stays at version 1/);
  });

  it('an older build is peer-too-old with the update, a machine in mode local names the fix, a read that does not answer names the machine', async () => {
    const old = await refresh(peer(() => ({ type: 'refused', reason: 'unknown-message', message: 'only run' })));
    expect(old).toMatchObject({ kind: 'failed', reason: 'peer-too-old' });
    expect(old.kind === 'failed' && old.fix).toMatch(/machine cli update/);
    const local = await refresh(peer(answerOf({ mode: 'local', version: 3, highestSeen: 3 })));
    expect(local).toMatchObject({ kind: 'failed', reason: 'mode-local' });
    expect(local.kind === 'failed' && local.fix).toMatch(/machine policy delegate/);
    expect(readPolicyRecord(a, uuid, readAdminPin(a).adminPublicKey)?.body.version).toBe(1);
  });

  it('a machine without the admin key is refused before any connection or passphrase, with where to run it', async () => {
    const prompts: string[] = [];
    const p = peer(() => undefined);
    const r = await refresh(p, prompts, b);
    expect(r).toMatchObject({ kind: 'failed', reason: 'no-admin-key' });
    expect([prompts.length, p.sessions]).toEqual([0, 0]);
  });
});

describe('machine admin policy refresh (command line)', () => {
  it('needs a machine, refuses an unknown subcommand, an unknown machine, and this machine, each with its next step', async () => {
    const missing = await cli(a, ['admin', 'policy', 'refresh']);
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(/needs a machine[\s\S]*Fix: machine admin policy refresh <machine>/);
    const unknown = await cli(a, ['admin', 'policy', 'frobnicate']);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toMatch(/unknown policy subcommand "frobnicate"/);
    const nobody = await cli(a, ['admin', 'policy', 'refresh', 'nobody']);
    expect(nobody.code).toBe(3);
    const self = await cli(a, ['admin', 'policy', 'refresh', 'desktop']);
    expect(self.err).toMatch(/that is this machine[\s\S]*machine allowed/);
    expect(existsSync(policyRecordFile(a, uuid))).toBe(true);
  });
});
