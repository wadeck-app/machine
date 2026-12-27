import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { MAX_DENY_ENTRIES, authorize, policyBodyVersion, signPolicy, type DenyEntry, type PolicyBody, type PolicyEntry, type SignedPolicy } from './policy.js';
import { buildPolicyOp, policyOpDigest, signPolicyOp, type OpItem, type SignedPolicyOp } from './policyOp.js';
import { admitOp, applyPolicyToStore, emptyOpStore, retainedOps, type OpStore } from './policyOpStore.js';
import { buildReads, checkReads, readsDigest } from './policyReads.js';

// Admission of ops and installation of a whole policy against the retained ops (policy-deltas-candidate.md 2.3, 2.6). Pure: the store is a value.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const PEER_Q = '22222222-2222-4222-8222-222222222222';
const admin = generateSigningKeyPair();
const KEY = keyId(admin.publicKey);
const ENV = { adminPublicKey: admin.publicKey, targetUuid: TARGET, now: NOW };

let counter = 0;
const id = (): string => `${String(++counter).padStart(22, '0')}`;
const rm = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'remove', expanded: text, ...over });
const block = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'deny', shell: 'sh', text, action: 'put', expanded: text, ...over });
const signedOp = (items: OpItem[], over: { id?: string; now?: number; windowSeconds?: number; target?: string } = {}): SignedPolicyOp =>
  signPolicyOp(buildPolicyOp({ target: over.target ?? TARGET, adminKeyId: KEY, signer: SIGNER, now: over.now ?? NOW, items, id: over.id ?? id(), ...(over.windowSeconds === undefined ? {} : { windowSeconds: over.windowSeconds }) }), admin.privateKeyPkcs8);

const ex = (command: string): PolicyEntry => ({ shell: 'sh', command });
const policy = (version: number, defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): SignedPolicy => {
  const b = { target: TARGET, version, baseVersion: version - 1, adminKeyId: KEY, issuedAt: NOW, notBefore: NOW - 60, notAfter: NOW + 3600, defaults, peers: {}, ...over } as PolicyBody;
  return signPolicy({ ...b, v: policyBodyVersion([b.defaults, ...Object.values(b.peers)], b.deny, b.aliases, { reads: b.reads, resets: b.resets }) }, admin.privateKeyPkcs8);
};
const storeAt = (base: SignedPolicy | null, over: Partial<OpStore> = {}): OpStore => ({ ...emptyOpStore(), base, version: base?.body.version ?? 0, highestSeen: base?.body.version ?? 0, ...over });
const admit = (store: OpStore, op: unknown, over: Record<string, unknown> = {}) => admitOp(store, op, { ...ENV, ...over });
const admitted = (store: OpStore, op: SignedPolicyOp): OpStore => {
  const r = admit(store, op);
  if (r.status !== 'admitted') {
    throw new Error(`not admitted: ${r.status} ${r.reason ?? ''} ${r.message}`);
  }
  return r.store;
};
const install = (store: OpStore, p: SignedPolicy, over: Record<string, unknown> = {}) => applyPolicyToStore(store, p, { ...ENV, ...over });
const asks = (b: PolicyBody, command: string) => authorize(b, PEER_Q, { shell: 'sh', command }, NOW, () => 0, 'admin', 'm', 'posix');

describe('admission of an op', () => {
  it('admits a valid op into an empty store (no base: nothing is allowed, 2.10) and keeps ops sorted by id', () => {
    const o2 = signedOp([rm('b')], { id: '2'.repeat(22) });
    const o1 = signedOp([rm('a')], { id: '1'.repeat(22) });
    const r = admit(admit(emptyOpStore(), o2).store, o1);
    expect(r).toMatchObject({ status: 'admitted', ack: true });
    expect(r.store.ops.map((o) => o.body.id)).toEqual(['1'.repeat(22), '2'.repeat(22)]);
  });

  it('reports what the op did to the base (status text): effects', () => {
    const store = storeAt(policy(5, [ex('uptime'), ex('df')]));
    const r = admit(store, signedOp([rm('uptime'), block('reboot')]));
    expect(r.effects?.map((e) => [e.action, e.removed, e.added])).toEqual([
      ['remove', 1, 0],
      ['put', 0, 1],
    ]);
  });

  it('a duplicate (same id, same digest) is acknowledged and changes nothing', () => {
    const o = signedOp([rm('uptime')]);
    const s1 = admitted(emptyOpStore(), o);
    const r = admit(s1, o);
    expect(r).toMatchObject({ status: 'duplicate', ack: true });
    expect(r.store).toEqual(s1);
  });

  it('the same id with ANOTHER digest is refused id-conflict (loud, never silently ignored)', () => {
    const first = signedOp([rm('uptime')], { id: 'C'.repeat(22) });
    const second = signedOp([rm('reboot')], { id: 'C'.repeat(22) });
    const r = admit(admitted(emptyOpStore(), first), second);
    expect(r).toMatchObject({ status: 'refused', reason: 'id-conflict', ack: true });
    expect(r.message).toMatch(/new id|sign it again|fresh/i);
  });

  it('an op already named by a whole policy (covered, same digest) is acknowledged as covered; another digest is id-conflict', () => {
    const o = signedOp([rm('uptime')]);
    const covered = [{ id: o.body.id, digest: policyOpDigest(o), until: o.body.notAfter + 30 }];
    expect(admit(storeAt(null, { covered }), o)).toMatchObject({ status: 'covered', ack: true });
    const other = signedOp([rm('reboot')], { id: o.body.id });
    expect(admit(storeAt(null, { covered }), other)).toMatchObject({ status: 'refused', reason: 'id-conflict' });
  });

  it('refuses past notAfter with expired (acked, the fix is a new op), and defers a window that has not begun (not-yet-valid, kept)', () => {
    const o = signedOp([rm('uptime')], { windowSeconds: 600 });
    const late = admit(emptyOpStore(), o, { now: NOW + 601 });
    expect(late).toMatchObject({ status: 'refused', reason: 'expired', ack: true });
    expect(late.message).toMatch(/sign it again/i);
    const early = admit(emptyOpStore(), o, { now: NOW - 500 });
    expect(early).toMatchObject({ status: 'deferred', reason: 'not-yet-valid', ack: false });
    expect(early.store).toEqual(emptyOpStore());
    expect(early.message).toMatch(/clock/);
    // up to 120 s ahead is tolerated, as for a policy
    expect(admit(emptyOpStore(), o, { now: NOW - 100 })).toMatchObject({ status: 'admitted' });
  });

  it('refuses a bad signature, another target, a local-mode machine, an unknown level, with the typed reason', () => {
    const o = signedOp([rm('uptime')]);
    const other = generateSigningKeyPair();
    expect(admit(emptyOpStore(), signPolicyOp(o.body, other.privateKeyPkcs8))).toMatchObject({ status: 'refused', reason: 'bad-signature', ack: true });
    expect(admit(emptyOpStore(), o, { targetUuid: '44444444-4444-4444-8444-444444444444' })).toMatchObject({ status: 'refused', reason: 'wrong-target' });
    expect(admit(emptyOpStore(), o, { mode: 'local' })).toMatchObject({ status: 'refused', reason: 'wrong-mode' });
    expect(admit(emptyOpStore(), { body: { ...o.body, level: 9 }, signature: o.signature })).toMatchObject({ status: 'refused', reason: 'unknown-level' });
    expect(admit(emptyOpStore(), 'garbage')).toMatchObject({ status: 'refused', reason: 'malformed' });
  });

  it('refuses fold-invalid when the item itself is invalid whatever the state (a typed block with an unknown type)', () => {
    const r = admit(emptyOpStore(), signedOp([block('kill <pid:nonsense>')]));
    expect(r).toMatchObject({ status: 'refused', reason: 'fold-invalid', ack: true });
  });

  it('defers fold-invalid when the item is fine alone but the state cannot be folded (a damaged base): kept, a later read can cure it', () => {
    const damaged = { ...policy(5, []), body: { ...policy(5, []).body, deny: [{ shell: 'sh', command: '<@gone> x' }], v: 5 as const } } as SignedPolicy;
    const r = admit(storeAt(damaged), signedOp([rm('uptime')]));
    expect(r).toMatchObject({ status: 'deferred', reason: 'fold-invalid', ack: false });
  });

  it('hard cap: the op past the retained cap is deferred store-full (kept, never evicts); the soft cap warns', () => {
    const caps = { soft: 2, hard: 3 };
    let s = emptyOpStore();
    const r1 = admit(s, signedOp([rm('a')]), { caps });
    s = r1.store;
    expect(r1.warnings).toEqual([]);
    const r2 = admit(s, signedOp([rm('b')]), { caps });
    expect(r2.warnings.join(' ')).toMatch(/\[warn\].*2 restrictions.*whole policy that reads them/);
    s = admit(r2.store, signedOp([rm('c')]), { caps }).store;
    const full = admit(s, signedOp([rm('d')]), { caps });
    expect(full).toMatchObject({ status: 'deferred', reason: 'store-full', ack: false });
    expect(full.store.ops).toHaveLength(3);
    expect(full.message).toMatch(/policy refresh|whole policy/);
  });

  it('deny cap: a block that would push the folded deny list over 50 is deferred deny-list-full and nothing is committed', () => {
    const deny: DenyEntry[] = Array.from({ length: MAX_DENY_ENTRIES }, (_, i) => ({ shell: 'sh', command: `cmd-${i}` }));
    const store = storeAt(policy(5, [], { deny }));
    const r = admit(store, signedOp([block('one-more')]));
    expect(r).toMatchObject({ status: 'deferred', reason: 'deny-list-full', ack: false });
    expect(r.store).toEqual(store);
    // a block already in the base does not count twice: duplicate content is admitted
    expect(admit(store, signedOp([block('cmd-3')]))).toMatchObject({ status: 'admitted' });
  });

  it('an op named by the reads of the base is not retained (effective retained set = ops minus covered minus base reads)', () => {
    const o = signedOp([rm('uptime')]);
    const base = policy(6, [], { reads: { ids: [o.body.id], digest: readsDigest([{ id: o.body.id, digest: policyOpDigest(o) }]) } });
    expect(retainedOps(storeAt(base, { ops: [o] }))).toEqual([]);
    expect(retainedOps(storeAt(null, { ops: [o], covered: [{ id: o.body.id, digest: policyOpDigest(o), until: NOW + 99 }] }))).toEqual([]);
    expect(retainedOps(storeAt(null, { ops: [o] }))).toEqual([o]);
  });
});

describe('reads: build and check', () => {
  const o1 = signedOp([rm('a')], { id: '1'.repeat(22) });
  const o2 = signedOp([rm('b')], { id: '2'.repeat(22) });

  it('the digest is sha256 over the sorted id:digest pairs, whatever the order given', () => {
    const a = readsDigest([{ id: o2.body.id, digest: policyOpDigest(o2) }, { id: o1.body.id, digest: policyOpDigest(o1) }]);
    const b = readsDigest([{ id: o1.body.id, digest: policyOpDigest(o1) }, { id: o2.body.id, digest: policyOpDigest(o2) }]);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(readsDigest([{ id: o1.body.id, digest: policyOpDigest(o1) }])).not.toBe(a);
  });

  it('buildReads names retained and covered ids, sorted; undefined when there is nothing to name', () => {
    expect(buildReads({ retained: [] })).toBeUndefined();
    const r = buildReads({ retained: [o2, o1], covered: ['0'.repeat(22)] });
    expect(r?.reads.ids).toEqual(['0'.repeat(22), '1'.repeat(22), '2'.repeat(22)]);
    expect(r?.omitted).toEqual([]);
  });

  it('partial reads: names as many as fit (retained first), reports the others as omitted', () => {
    const r = buildReads({ retained: [o1, o2], maxIds: 1 });
    expect(r?.named).toEqual([o1.body.id]);
    expect(r?.omitted).toEqual([o2.body.id]);
    expect(r?.reads.digest).toBe(readsDigest([{ id: o1.body.id, digest: policyOpDigest(o1) }]));
  });

  it('checkReads: unknown id, wrong digest, and covered ids skipped in the digest', () => {
    const store = storeAt(null, { ops: [o1], covered: [{ id: o2.body.id, digest: policyOpDigest(o2), until: NOW + 9 }] });
    const good = buildReads({ retained: [o1], covered: [o2.body.id] })?.reads;
    expect(checkReads(good!, store)).toMatchObject({ ok: true });
    expect(checkReads({ ids: ['9'.repeat(22)], digest: 'a'.repeat(64) }, store)).toMatchObject({ ok: false, reason: 'reads-unknown' });
    expect(checkReads({ ...good!, digest: 'b'.repeat(64) }, store)).toMatchObject({ ok: false, reason: 'reads-mismatch', message: expect.stringContaining('read again') });
  });
});

describe('a whole policy against retained ops', () => {
  const removeUptime = (): SignedPolicyOp => signedOp([rm('uptime')], { id: '1'.repeat(22) });
  const removeDf = (): SignedPolicyOp => signedOp([rm('df')], { id: '2'.repeat(22) });

  it('a policy that read nothing installs, and the retained restrictions stay on top: the restriction wins over its re-allow', () => {
    const store = admitted(storeAt(policy(5, [ex('uptime')])), removeUptime());
    const r = install(store, policy(6, [ex('uptime'), ex('ls')]));
    expect(r).toMatchObject({ ok: true, kind: 'installed' });
    if (!r.ok) {
      return;
    }
    expect(r.store).toMatchObject({ version: 6, highestSeen: 6 });
    expect(r.store.ops).toHaveLength(1);
    expect(r.effective.body.defaults.map((e) => e.command)).toEqual(['ls']);
    expect(r.heldBack.map((e) => e.opId)).toEqual(['1'.repeat(22)]);
    expect(r.warnings.join(' ')).toMatch(/not in force.*had not read/);
  });

  it('a policy that read the op drops it: the re-allow stands, the id becomes covered with its digest until notAfter + 30 s', () => {
    const o = removeUptime();
    const store = admitted(storeAt(policy(5, [ex('uptime')])), o);
    const reads = buildReads({ retained: [o] })!.reads;
    const r = install(store, policy(6, [ex('uptime')], { reads }));
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) {
      return;
    }
    expect(r.store.ops).toEqual([]);
    expect(r.store.covered).toEqual([{ id: o.body.id, digest: policyOpDigest(o), until: o.body.notAfter + 30 }]);
    expect(r.dropped).toEqual([o.body.id]);
    expect(r.effective.body.defaults.map((e) => e.command)).toEqual(['uptime']);
    // the same op arriving again is covered, not re-admitted
    expect(admit(r.store, o)).toMatchObject({ status: 'covered' });
  });

  it('reads may be partial: the op it did not name stays on top and still removes its entry', () => {
    const o1 = removeUptime();
    const o2 = removeDf();
    const store = admitted(admitted(storeAt(policy(5, [ex('uptime'), ex('df')])), o1), o2);
    const r = install(store, policy(6, [ex('uptime'), ex('df')], { reads: buildReads({ retained: [o1] })!.reads }));
    if (!r.ok) {
      throw new Error(r.message);
    }
    expect(r.store.ops.map((o) => o.body.id)).toEqual([o2.body.id]);
    expect(r.effective.body.defaults.map((e) => e.command)).toEqual(['uptime']);
  });

  it('refuses reads-unknown for an id the target never held, naming it', () => {
    const store = admitted(storeAt(policy(5, [])), removeUptime());
    const r = install(store, policy(6, [], { reads: { ids: ['9'.repeat(22)], digest: readsDigest([]) } }));
    expect(r).toMatchObject({ ok: false, reason: 'reads-unknown' });
    expect(r.ok ? '' : r.message).toContain('9'.repeat(22));
  });

  it('refuses reads-mismatch when the digest does not match the retained ops (read again)', () => {
    const o = removeUptime();
    const store = admitted(storeAt(policy(5, [])), o);
    const r = install(store, policy(6, [], { reads: { ids: [o.body.id], digest: 'c'.repeat(64) } }));
    expect(r).toMatchObject({ ok: false, reason: 'reads-mismatch' });
    expect(r.ok ? '' : r.message).toMatch(/read again/);
  });

  it('refuses deny-list-full when the policy plus the blocks it did not read exceed 50, naming them; reading them fixes it', () => {
    const o = signedOp([block('late-block')], { id: '1'.repeat(22) });
    const store = admitted(storeAt(policy(5, [])), o);
    const deny: DenyEntry[] = Array.from({ length: MAX_DENY_ENTRIES }, (_, i) => ({ shell: 'sh', command: `cmd-${i}` }));
    const blind = install(store, policy(6, [], { deny }));
    expect(blind).toMatchObject({ ok: false, reason: 'deny-list-full' });
    expect(blind.ok ? '' : blind.message).toContain('late-block');
    expect(blind.ok ? '' : blind.message).toMatch(/policy refresh/);
    const informed = install(store, policy(6, [], { deny, reads: buildReads({ retained: [o] })!.reads }));
    expect(informed).toMatchObject({ ok: true });
  });

  it('refuses covered-full at the covered cap, naming the date the oldest leaves', () => {
    const o = removeUptime();
    const store = admitted(storeAt(policy(5, [ex('uptime')]), { covered: [{ id: '8'.repeat(22), digest: 'd'.repeat(64), until: NOW + 7200 }] }), o);
    const r = install(store, policy(6, [], { reads: buildReads({ retained: [o] })!.reads }), { caps: { covered: 1 } });
    expect(r).toMatchObject({ ok: false, reason: 'covered-full' });
    expect(r.ok ? '' : r.message).toContain(new Date((NOW + 7200) * 1000).toISOString());
  });

  it('forgets covered ids whose until has passed', () => {
    const store = storeAt(policy(5, []), { covered: [{ id: '8'.repeat(22), digest: 'd'.repeat(64), until: NOW - 1 }] });
    const r = install(store, policy(6, []));
    expect(r.ok && r.store.covered).toEqual([]);
  });

  it('keeps the ordinary refusals: stale base, rollback, wrong signature, with their reasons', () => {
    const store = storeAt(policy(5, []), { highestSeen: 7 });
    expect(install(store, policy(9, [], { baseVersion: 8 }))).toMatchObject({ ok: false, reason: 'stale-base' });
    expect(install(storeAt(policy(5, []), { highestSeen: 7 }), policy(6, []))).toMatchObject({ ok: false, reason: 'rollback' });
    const other = generateSigningKeyPair();
    const forged = signPolicy(policy(6, []).body, other.privateKeyPkcs8);
    expect(install(storeAt(policy(5, [])), forged)).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('a re-sent policy identical to the installed base is already installed (acknowledged), never refused stale-base', () => {
    const p = policy(5, [ex('uptime')]);
    const store = admitted(storeAt(p), removeUptime());
    const r = install(store, p);
    expect(r).toMatchObject({ ok: true, kind: 'already-installed' });
    expect(r.ok && r.store).toEqual(store);
  });

  it('a block holds: the folded body refuses the command while the policy that did not read it allows it', () => {
    const o = signedOp([block('reboot')]);
    const store = admitted(storeAt(policy(5, [ex('reboot')])), o);
    const r = install(store, policy(6, [ex('reboot'), ex('ls')]));
    if (!r.ok) {
      throw new Error(r.message);
    }
    expect(asks(r.effective.body, 'reboot')).toMatchObject({ allowed: false, reason: 'deny-listed' });
    expect(asks(r.effective.body, 'ls')).toMatchObject({ allowed: true });
  });
});

describe('signed reset (2.3)', () => {
  const TOKEN = 'T'.repeat(22);
  const DIGEST = 'e'.repeat(64);
  const pending = { token: TOKEN, fileDigest: DIGEST, resetBase: 57 };
  const damagedStore = storeAt(null, { version: 0, highestSeen: 0 });
  const resetPolicy = (over: Partial<PolicyBody> = {}) => policy(58, [ex('ls')], { baseVersion: 57, resets: TOKEN, ...over });
  const damaged = { state: 'damaged' as const, fileDigest: DIGEST };

  it('installs on baseVersion = resetBase, drops the retained ops, consumes the token, keeps covered, raises the floor', () => {
    const covered = [{ id: '8'.repeat(22), digest: 'd'.repeat(64), until: NOW + 99 }];
    const store = storeAt(null, { covered, highestSeen: 60, ops: [signedOp([rm('x')])] });
    const r = install(store, resetPolicy(), { reset: { pending, health: damaged } });
    if (!r.ok) {
      throw new Error(r.message);
    }
    expect(r.store).toMatchObject({ version: 58, highestSeen: 60, ops: [], covered, resetsConsumed: [TOKEN] });
    expect(r.store.base?.body.version).toBe(58);
  });

  it('reset-not-needed when the store verifies clean now', () => {
    expect(install(storeAt(policy(57, [])), resetPolicy(), { reset: { pending, health: { state: 'ok' } } })).toMatchObject({ ok: false, reason: 'reset-not-needed' });
  });

  it('reset-stale when there is no pending token, another token, or another file digest (the file changed since)', () => {
    expect(install(damagedStore, resetPolicy(), { reset: { health: damaged } })).toMatchObject({ ok: false, reason: 'reset-stale' });
    expect(install(damagedStore, resetPolicy(), { reset: { pending: { ...pending, token: 'U'.repeat(22) }, health: damaged } })).toMatchObject({ ok: false, reason: 'reset-stale' });
    expect(install(damagedStore, resetPolicy(), { reset: { pending, health: { state: 'damaged', fileDigest: 'f'.repeat(64) } } })).toMatchObject({ ok: false, reason: 'reset-stale' });
  });

  it('is single-use: a token already consumed is reset-stale', () => {
    const consumed = storeAt(null, { resetsConsumed: [TOKEN] });
    expect(install(consumed, resetPolicy(), { reset: { pending, health: damaged } })).toMatchObject({ ok: false, reason: 'reset-stale' });
  });

  it('answers a wrong baseVersion with stale-base naming the reset base (not the unreadable store version 0)', () => {
    const r = install(damagedStore, resetPolicy({ baseVersion: 3, version: 4 }), { reset: { pending, health: damaged } });
    expect(r).toMatchObject({ ok: false, reason: 'stale-base' });
    expect(r.ok ? '' : r.message).toContain('57');
  });

  it('keeps the signature checks: a reset forged by another key is bad-signature', () => {
    const other = generateSigningKeyPair();
    const forged = signPolicy(resetPolicy().body, other.privateKeyPkcs8);
    expect(install(damagedStore, forged, { reset: { pending, health: damaged } })).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('a re-sent reset after the commit is already installed (the store holds it as its base)', () => {
    const p = resetPolicy();
    const r1 = install(damagedStore, p, { reset: { pending, health: damaged } });
    if (!r1.ok) {
      throw new Error(r1.message);
    }
    expect(install(r1.store, p, { reset: { pending, health: { state: 'ok' } } })).toMatchObject({ ok: true, kind: 'already-installed' });
  });
});
