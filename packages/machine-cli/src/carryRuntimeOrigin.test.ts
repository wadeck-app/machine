import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DOCUMENT_DOMAIN_V2, buildCarryAck, documentId, generateSigningKeyPair, signDocument, type Json, type SignedDocument } from '@wadeck-app/machine-core';
import { originFile, readOrigin, recordOriginCopy, type OriginEntry } from './carryOrigin.js';
import { carrySettingsFile } from './carrySettings.js';
import { createCarryRuntime, type CarryRuntimeOptions } from './carryRuntime.js';
import { makeStoreFixture } from './policyStoreFixture.js';

// carriers.md WP-11 (daemon side, D-C38): the daemon ADOPTS the copies the signing process kept in carry-origin.json into its carry store, so this machine hands them over
// when the addressee returns; a verified signed ack closes the entry (applied) and clears the notices. Fake timer and connection: nothing dials.

const P1 = '11111111-1111-4111-8111-111111111111';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(over: { notices?: (e: OriginEntry) => string[] } = {}) {
  const fx = makeStoreFixture('machine-carry-origin-');
  dirs.push(fx.dir);
  const p1 = generateSigningKeyPair();
  const logs: string[] = [];
  const connects: string[] = [];
  const timers = new Map<number, () => void>();
  let next = 1;
  const cleared: OriginEntry[] = [];
  const nowS = Math.floor(Date.now() / 1000);
  const options: CarryRuntimeOptions = {
    configDir: fx.dir,
    self: { uuid: fx.uuid, name: 'me', createdAt: '', identity: { publicKey: 'x', privateKeyPkcs8: new Uint8Array(0) } } as never,
    now: () => nowS,
    nowMs: () => Date.now(),
    log: (l) => void logs.push(l),
    audit: () => undefined,
    network: () => ({
      directory: {
        machines: () => [{ uuid: P1, name: 'mac-m2' }] as never,
        find: (uuid: string) => (uuid === P1 ? { peerId: P1, name: 'mac-m2', identityPublicKey: p1.publicKey, pairSecret: Buffer.alloc(32) } : undefined),
      },
      revocations: [],
    }),
    adminPublicKey: () => fx.adminPublicKey,
    revocation: { state: () => ({ digest: '0'.repeat(64), version: 0, lists: [] }), install: () => ({ changed: false }), seen: () => undefined },
    applyDocument: () => ({ status: 'not-enrolled' }),
    handled: { add: () => undefined, flush: () => undefined },
    timer: { set: (fn) => (timers.set(next, fn), next++), clear: (h) => void timers.delete(h as number) },
    connect: async (peer) => {
      connects.push(peer.peerId);
      throw new Error('cannot connect in a test');
    },
    interfaces: () => 'wifi',
    onOriginApplied: (e) => {
      cleared.push(e);
      return over.notices?.(e) ?? [];
    },
  };
  const doc = (n: number, expiresAt = nowS + 86_400): SignedDocument => {
    const body = { v: 2, kind: 'policy', to: P1, id: documentId(`origin:${n}`), issuedAt: nowS - 10, expiresAt, payload: { sealed: 'c2VhbGVk' } };
    return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, fx.adminPrivateKeyPkcs8) } as unknown as SignedDocument;
  };
  return { fx, p1, logs, connects, cleared, options, doc, nowS };
}

describe('the daemon adopts the origin copies', () => {
  it('at start: the copy is in the store (held for its addressee), which is dialed', async () => {
    const w = setup();
    const document = w.doc(1);
    recordOriginCopy(w.fx.dir, { document, toName: 'mac-m2', holders: [{ uuid: '33333333-3333-4333-8333-333333333333', name: 'thinkcentre', at: w.nowS }] }, w.nowS);
    const rt = createCarryRuntime(w.options);
    rt.start();
    await rt.idle();
    expect(rt.deps()?.store.has(document.body.id)).toBe(true);
    expect(w.connects).toContain(P1);
    expect(w.logs.join('\n')).toMatch(/carry: 1 document signed on this machine is now held for its addressee/);
    rt.stop();
  });

  it('adopting again changes nothing and says nothing more (a duplicate)', async () => {
    const w = setup();
    recordOriginCopy(w.fx.dir, { document: w.doc(1), toName: 'mac-m2', holders: [] }, w.nowS);
    const rt = createCarryRuntime(w.options);
    rt.adoptOrigin();
    const lines = w.logs.length;
    rt.adoptOrigin();
    expect(w.logs.length).toBe(lines);
    rt.stop();
  });

  it('a verified signed ack of the addressee closes the entry as applied and hands the sidecar to the notice cleaner; the copy is never re-adopted', async () => {
    const w = setup();
    const document = w.doc(1);
    recordOriginCopy(w.fx.dir, { document, toName: 'mac-m2', holders: [], sidecar: { kind: 'notice-recipients', noticeList: { body: { serial: 2 } } as never } }, w.nowS);
    const rt = createCarryRuntime(w.options);
    rt.adoptOrigin();
    const ack = buildCarryAck({ id: document.body.id, to: P1, outcome: 'installed', exp: document.body.expiresAt }, w.p1.privateKeyPkcs8);
    expect(rt.deps()?.store.applyAck(ack, () => w.p1.publicKey).status).toBe('dropped');
    rt.adoptOrigin();
    const [entry] = readOrigin(w.fx.dir, w.nowS);
    expect(entry?.applied).toBeDefined();
    expect(entry?.document).toBeUndefined();
    expect(w.cleared.map((e) => [e.meta.id, e.sidecar?.kind])).toEqual([[document.body.id, 'notice-recipients']]);
    expect(rt.deps()?.store.has(document.body.id)).toBe(false);
    rt.adoptOrigin();
    expect(w.cleared).toHaveLength(1);
    rt.stop();
  });

  it('a cleaner warning is logged with [warn]', async () => {
    const w = setup({ notices: () => ['the stored request notices of "mac-m2" were not cleaned'] });
    const document = w.doc(1);
    recordOriginCopy(w.fx.dir, { document, toName: 'mac-m2', holders: [] }, w.nowS);
    const rt = createCarryRuntime(w.options);
    rt.adoptOrigin();
    rt.deps()?.store.applyAck(buildCarryAck({ id: document.body.id, to: P1, outcome: 'installed', exp: document.body.expiresAt }, w.p1.privateKeyPkcs8), () => w.p1.publicKey);
    rt.adoptOrigin();
    expect(w.logs.some((l) => /^\[warn\] carry: .*not cleaned/.test(l))).toBe(true);
    rt.stop();
  });

  it('with the hold switch off nothing is adopted, and the entry stays for later; said once with the fix', async () => {
    const w = setup();
    writeFileSync(carrySettingsFile(w.fx.dir), JSON.stringify({ v: 1, hold: false, exclude: [] }));
    const document = w.doc(1);
    recordOriginCopy(w.fx.dir, { document, toName: 'mac-m2', holders: [] }, w.nowS);
    const rt = createCarryRuntime(w.options);
    rt.adoptOrigin();
    rt.adoptOrigin();
    expect(rt.deps()?.store.has(document.body.id)).toBe(false);
    expect(w.logs.filter((l) => /^\[warn\] carry: .*carry-origin\.json.*machine carry on/.test(l))).toHaveLength(1);
    expect(readOrigin(w.fx.dir, w.nowS)[0]?.document).toBeDefined();
    rt.stop();
  });

  it('a damaged origin file is one [warn] naming the file and the fix, not a stop', async () => {
    const w = setup();
    writeFileSync(originFile(w.fx.dir), '{ not json');
    const rt = createCarryRuntime(w.options);
    rt.adoptOrigin();
    rt.adoptOrigin();
    expect(w.logs.filter((l) => /^\[warn\] carry: .*carry-origin\.json.*not valid JSON/.test(l))).toHaveLength(1);
    expect(rt.deps()).toBeDefined();
    rt.stop();
  });

  it('a refused copy (not an ack) is named once with its reason and is never deleted', async () => {
    const w = setup();
    const document = w.doc(1);
    recordOriginCopy(w.fx.dir, { document: { ...document, signature: 'AAAA' } as SignedDocument, toName: 'mac-m2', holders: [] }, w.nowS);
    const rt = createCarryRuntime(w.options);
    rt.adoptOrigin();
    rt.adoptOrigin();
    expect(w.logs.filter((l) => /^\[warn\] carry: the copy of the policy document for mac-m2/.test(l))).toHaveLength(1);
    expect(readOrigin(w.fx.dir, w.nowS)[0]?.document).toBeDefined();
    rt.stop();
  });
});
