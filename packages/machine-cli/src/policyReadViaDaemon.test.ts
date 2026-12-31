import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newPolicyRead, signPolicy, signPolicyRead, type SignedPolicy } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { readMachine } from './identity.js';
import { updateConnection } from './connectionsStore.js';
import { logSettingsFile } from './log/logSettings.js';
import { policyReadCommand } from './policyReadViaDaemon.js';
import type { openPeerSession } from './requestsViaDaemon.js';
import { policyRecordFile, readPolicyRecord, takeRecordNotices } from './policyRecord.js';
import { policyAnswer, provision } from './testing.js';
import { writeFileSync } from 'node:fs';

// The page asks a machine for the policy it enforces now (MACH-174 D1): the browser signed the read with the admin key, the daemon forwards it, verifies the answer with the
// same function as the CLI (fetchVerifiedBase) and answers the page. The daemon signs nothing and holds no key: the key of the tests only builds the fixtures.

const nowS = (): number => Math.floor(Date.now() / 1000);
let root: string;
let a: string;
let uuid: string;
let selfUuid: string;
let key: Uint8Array;
let template: SignedPolicy['body'];
let pk: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-policyreadviad-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  const passphrase = await provision(root, a, b, [{ shell: 'sh', command: 'echo one' }]);
  uuid = readMachine(b).uuid;
  selfUuid = readMachine(a).uuid;
  pk = readAdminPin(a).adminPublicKey;
  key = (await unlockAdminKey(a, async () => passphrase)).privateKeyPkcs8;
  template = (readPolicyRecord(a, uuid, pk) as SignedPolicy).body;
  takeRecordNotices();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const atVersion = (version: number): SignedPolicy => signPolicy({ ...template, version, baseVersion: version - 1, defaults: [{ shell: 'sh', command: 'echo moved' }] } as SignedPolicy['body'], key);
const request = (over: { source?: string; target?: string } = {}) => signPolicyRead(newPolicyRead({ source: over.source ?? selfUuid, target: over.target ?? uuid, now: nowS() }), key);
const peerAnswering = (reply: (frame: any) => unknown) => {
  const closed: boolean[] = [];
  const session = { send: (frame: unknown) => void (pending = reply(frame)), next: async () => pending, close: () => void closed.push(true) } as unknown as PeerSession;
  let pending: unknown;
  return { open: (async () => ({ ok: true as const, session })) as unknown as typeof openPeerSession, closed };
};
const run = (payload: unknown, open: typeof openPeerSession) => policyReadCommand(a, payload, nowS(), { open });

describe('the daemon forwards the read the browser signed', () => {
  it('returns the verified policy of the target, replaces the copy held here, and closes the connection', async () => {
    const peer = peerAnswering((frame) => policyAnswer(frame, atVersion(55)));
    const r = await run({ peer: 'laptop', request: await request() }, peer.open);
    expect(r).toMatchObject({ ok: true, read: true, version: 55, current: { body: { version: 55 } }, cache: { before: 1, change: 'replaced' } });
    expect(readPolicyRecord(a, uuid, pk)?.body.version).toBe(55);
    expect(peer.closed).toEqual([true]);
  });

  it('a target with no policy answers version 0, current null, and says it in the notes of the page', async () => {
    const r = await run({ peer: 'laptop', request: await request() }, peerAnswering((frame) => policyAnswer(frame, undefined)).open);
    expect(r).toMatchObject({ ok: true, read: true, version: 0, current: null });
    expect((r as { notes: string[] }).notes.join('\n')).toMatch(/laptop has no policy yet \(version 0\): this change builds from nothing/);
  });

  it('a target that cannot be reached is a STATE of the page, not an error: the choice with the last verified copy, its notes and the way to re-sign', async () => {
    const r = await run({ peer: 'laptop', request: await request() }, (async () => ({ ok: false, reason: 'unreachable', message: 'cannot reach laptop: connect timed out' })) as unknown as typeof openPeerSession);
    expect(r).toMatchObject({ ok: true, read: false, reason: 'unreachable', copy: { version: 1, current: { body: { version: 1 } } } });
    expect((r as { message: string }).message).toMatch(/laptop cannot be reached \(cannot reach laptop: connect timed out\)/);
    expect((r as { fix: string }).fix).toMatch(/machine admin policy refresh laptop/);
  });

  it('an older build (unknown-message) is the same state with the update fix; no copy held here says so as version 0', async () => {
    rmSync(policyRecordFile(a, uuid));
    rmSync(join(a, 'policies', `${uuid}.confirmed.json`));
    const r = await run({ peer: 'laptop', request: await request() }, peerAnswering(() => ({ type: 'refused', reason: 'unknown-message', message: 'only run' })).open);
    expect(r).toMatchObject({ ok: true, read: false, reason: 'peer-too-old', copy: { version: 0, current: null } });
    expect((r as { fix: string }).fix).toMatch(/machine cli update/);
    expect((r as { fix: string }).fix).toMatch(/none held here: version 0, empty/);
  });

  it('a damaged copy is said in the notes of the choice, never silent', async () => {
    writeFileSync(policyRecordFile(a, uuid), '{ broken');
    const r = await run({ peer: 'laptop', request: await request() }, (async () => ({ ok: false, reason: 'unreachable', message: 'down' })) as unknown as typeof openPeerSession);
    expect(r).toMatchObject({ ok: true, read: false, copy: { version: 0, current: null } });
    expect((r as { notes: string[] }).notes.join('\n')).toMatch(/not a valid policy record/);
  });

  it('what the target answered and the admin cannot build on is a refusal with cause and fix: mode local, a document signed by another key, a restored target', async () => {
    expect(await run({ peer: 'laptop', request: await request() }, peerAnswering((frame) => policyAnswer(frame, undefined, { mode: 'local', version: 3, highestSeen: 3 })).open)).toMatchObject({ ok: false, reason: 'mode-local', message: expect.stringMatching(/machine policy delegate/) });
    // flip the FIRST character: the last base64url character of a 64-byte signature carries 4 unused bits, so changing it can leave the decoded bytes (and the verdict) unchanged
    const forged = { ...atVersion(9), signature: atVersion(9).signature.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) };
    expect(await run({ peer: 'laptop', request: await request() }, peerAnswering((frame) => policyAnswer(frame, forged)).open)).toMatchObject({ ok: false, reason: 'bad-signature' });
    expect(await run({ peer: 'laptop', request: await request() }, peerAnswering((frame) => policyAnswer(frame, atVersion(9), { highestSeen: 12 })).open)).toMatchObject({ ok: false, reason: 'restored-target' });
    expect(readPolicyRecord(a, uuid, pk)?.body.version).toBe(1);
  });

  it('refuses before opening a connection: a bad payload, an unknown peer, a request for another machine or from another machine, a request signed by another key', async () => {
    const never = (async () => {
      throw new Error('a connection was opened');
    }) as unknown as typeof openPeerSession;
    expect(await run({ peer: 'laptop' }, never)).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(await run({ peer: 'nobody', request: await request() }, never)).toMatchObject({ ok: false, reason: 'unknown-peer' });
    expect(await run({ peer: 'laptop', request: await request({ target: selfUuid }) }, never)).toMatchObject({ ok: false, reason: 'wrong-target' });
    expect(await run({ peer: 'laptop', request: await request({ source: uuid }) }, never)).toMatchObject({ ok: false, reason: 'source-mismatch' });
    const other = signPolicyRead(newPolicyRead({ source: selfUuid, target: uuid, now: nowS() }), (await import('@wadeck-app/machine-core')).generateSigningKeyPair().privateKeyPkcs8);
    expect(await run({ peer: 'laptop', request: other }, never)).toMatchObject({ ok: false, reason: 'bad-signature' });
  });
});

describe('MACH-260: the next action of an unreachable target says what the wake setup allows', () => {
  const down = (async () => ({ ok: false, reason: 'unreachable', message: 'down' })) as unknown as typeof openPeerSession;
  const configure = () => updateConnection(a, uuid, () => ({ type: 'ping-if-not-reachable-magic-packet', wake: { mac: 'aa:bb:cc:dd:ee:ff' } }));
  const fix = async () => ((await run({ peer: 'laptop', request: await request() }, down)) as { fix: string }).fix;

  it('wake configured: it never asks the person to start the machine and reload', async () => {
    configure();
    const text = await fix();
    expect(text).toMatch(/check that laptop is powered and on the network, then sign again/);
    expect(text).not.toMatch(/reload/);
  });

  it('not configured: names how to configure it', async () => {
    expect(await fix()).toMatch(/start laptop, then sign again.*machine peer connect laptop --wake-mac/);
  });

  it('left aside (log-settings.json): says why it is not woken', async () => {
    configure();
    writeFileSync(logSettingsFile(a), JSON.stringify({ v: 1, leftAside: ['laptop'] }));
    const text = await fix();
    expect(text).toMatch(/laptop is left aside/);
    expect(text).toContain(logSettingsFile(a));
  });

  it('a damaged log-settings.json: the cause is told', async () => {
    configure();
    writeFileSync(logSettingsFile(a), '{ broken');
    expect(await fix()).toMatch(/log-settings\.json/);
  });
});
