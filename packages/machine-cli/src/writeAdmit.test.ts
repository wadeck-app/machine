import { describe, expect, it } from 'vitest';
import { buildPolicyOp, generateSigningKeyPair, keyId, signPolicyOp, type OpItem, type PolicyOpBody, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { FakeStoreFs, fakeEnv } from '@wadeck-app/machine-core/src/storeFsFake.js';
import { admitWriteOp, readWriteOpRows, readWriteOps, writeOpState, type WriteAdmitCtx } from './writeAdmit.js';

// MACH-239 step 1, store part: ONE op through the convergent fold and the per-key store, with typed outcomes. FakeStoreFs: no disk.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const admin = generateSigningKeyPair();
const KEY = keyId(admin.publicKey);
const DIR = '/cfg';

const allow = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'put', expanded: text, ...over });
const remove = (text: string): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'remove', expanded: text });
let counter = 0;
const nextId = (): string => `op${String(counter++).padStart(20, '0')}`;
const sign = (items: OpItem[], at = NOW, over: Partial<PolicyOpBody> = {}): SignedPolicyOp =>
  signPolicyOp({ ...buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: at, items, id: nextId() }), ...over }, admin.privateKeyPkcs8, { allowWrites: true });

function setup(over: Partial<WriteAdmitCtx> = {}) {
  const clock = { ms: NOW * 1000 };
  const fs = new FakeStoreFs(() => clock.ms, 'posix');
  const env = fakeEnv('a', clock);
  const ctx = (now = NOW): WriteAdmitCtx => ({ fs, env, dir: DIR, adminPublicKey: admin.publicKey, targetUuid: TARGET, now, ...over });
  return { fs, ctx };
}

describe('admitWriteOp', () => {
  it('admits an allow: acknowledged, one generation, the winning write is the put at issuedAt with the op id', () => {
    const { ctx } = setup();
    const op = sign([allow('uptime')]);
    const r = admitWriteOp(ctx(), op);
    expect(r).toMatchObject({ status: 'admitted', ack: true, gen: 1 });
    const held = readWriteOps(ctx());
    expect(held.kind).toBe('ok');
    if (held.kind === 'ok') {
      expect(held.state.writes.map((w) => [w.write.kind, w.write.at, w.write.wid])).toEqual([['put', NOW, op.body.id]]);
    }
  });

  it('the same op again is a duplicate (acknowledged, nothing written)', () => {
    const { ctx, fs } = setup();
    const op = sign([allow('uptime')]);
    admitWriteOp(ctx(), op);
    const before = fs.names(DIR).sort().join();
    expect(admitWriteOp(ctx(), op)).toMatchObject({ status: 'duplicate', ack: true });
    expect(fs.names(DIR).sort().join()).toBe(before);
  });

  it('the same id with other content is refused id-conflict, naming the fix', () => {
    const { ctx } = setup();
    const first = sign([allow('uptime')]);
    admitWriteOp(ctx(), first);
    const clash = sign([allow('uptime', { limits: { maxCalls: 3 } })], NOW, { id: first.body.id });
    const r = admitWriteOp(ctx(), clash);
    expect(r).toMatchObject({ status: 'refused', reason: 'id-conflict', ack: true });
    expect(r.message).toMatch(/new id|sign it again/);
  });

  it('a date more than 120 s ahead is REFUSED clock-ahead and nothing is written', () => {
    const { ctx, fs } = setup();
    const r = admitWriteOp(ctx(), sign([allow('uptime')], NOW + 121));
    expect(r).toMatchObject({ status: 'refused', reason: 'clock-ahead', ack: true });
    expect(fs.names(DIR).filter((n) => n.startsWith('write-store.'))).toEqual([]);
  });

  it('an expired op is refused expired', () => {
    const { ctx } = setup();
    expect(admitWriteOp(ctx(NOW + 5 * 86_400), sign([allow('uptime')]))).toMatchObject({ status: 'refused', reason: 'expired', ack: true });
  });

  it('a forged op is refused and leaves no status row (its id is not the admin)', () => {
    const { ctx } = setup();
    const op = sign([allow('uptime')]);
    const r = admitWriteOp(ctx(), { ...op, signature: 'A'.repeat(86) });
    expect(r).toMatchObject({ status: 'refused', reason: 'bad-signature' });
    expect(readWriteOpRows(ctx())).toEqual([]);
  });

  it('an older allow arriving AFTER a later remove of the same key is shadowed: acknowledged, reported, the remove stays the winner', () => {
    const { ctx } = setup();
    const later = sign([remove('uptime'), allow('other')], NOW + 10);
    const older = sign([allow('uptime')], NOW);
    admitWriteOp(ctx(NOW + 10), later);
    const r = admitWriteOp(ctx(NOW + 10), older);
    expect(r).toMatchObject({ status: 'admitted', ack: true });
    if (r.status === 'admitted') {
      expect(r.items.map((i) => i.outcome)).toEqual(['lost']);
    }
    expect(writeOpState(ctx(NOW + 10), older.body.id)).toBe('shadowed');
    expect(writeOpState(ctx(NOW + 10), later.body.id)).toBe('admitted');
  });

  it('an op that wins is reported admitted, and becomes shadowed when a later write replaces it', () => {
    const { ctx } = setup();
    const a = sign([allow('uptime')], NOW);
    admitWriteOp(ctx(), a);
    expect(writeOpState(ctx(), a.body.id)).toBe('admitted');
    admitWriteOp(ctx(NOW + 5), sign([remove('uptime'), allow('x')], NOW + 5));
    expect(writeOpState(ctx(NOW + 5), a.body.id)).toBe('shadowed');
  });

  it('a refused op is reported refused:<reason>; an unknown id is undefined', () => {
    const { ctx } = setup();
    const op = sign([allow('uptime')], NOW + 500);
    admitWriteOp(ctx(), op);
    expect(writeOpState(ctx(), op.body.id)).toBe('refused:clock-ahead');
    expect(writeOpState(ctx(), 'Z'.repeat(22))).toBeUndefined();
  });

  it('a full store DEFERS (not acknowledged) with the store-full reason and the fix', () => {
    const { ctx } = setup({ caps: { keys: 1 } });
    admitWriteOp(ctx(), sign([allow('a')]));
    const r = admitWriteOp(ctx(), sign([allow('b')]));
    expect(r).toMatchObject({ status: 'deferred', reason: 'store-full', ack: false });
    expect(r.message).toMatch(/wait|remove/);
  });

  it('a damaged store DEFERS with store-damaged and the repair text', () => {
    const { ctx, fs } = setup();
    admitWriteOp(ctx(), sign([allow('a')]));
    fs.writeFileAtomic(`${DIR}/write-store.0000000001.json`, '{broken');
    expect(admitWriteOp(ctx(), sign([allow('b')]))).toMatchObject({ status: 'deferred', reason: 'store-damaged', ack: false });
  });

  it('a state that cannot be composed (the check hook says why) DEFERS with the reason and writes nothing', () => {
    const { ctx, fs } = setup({ check: () => ({ reason: 'deny-list-full', message: 'the folded deny list would hold 51 entries' }) });
    const r = admitWriteOp(ctx(), sign([allow('a')]));
    expect(r).toMatchObject({ status: 'deferred', reason: 'deny-list-full', ack: false });
    expect(fs.names(DIR).filter((n) => n.startsWith('write-store.'))).toEqual([]);
  });

  it('every verified write is re-verified at load: a stored write whose op was altered makes the store unusable', () => {
    const { ctx, fs } = setup();
    admitWriteOp(ctx(), sign([allow('uptime')]));
    const file = `${DIR}/write-store.0000000001.json`;
    fs.writeFileAtomic(file, fs.read(file).replace('uptime', 'rm -rf'));
    const held = readWriteOps(ctx());
    expect(held.kind).toBe('refused');
  });
});
