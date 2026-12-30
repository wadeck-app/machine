import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { generationName, type GenerationRecord, type SignedPolicy, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { FakeStoreFs, SimulatedCrash, fakeEnv } from '@wadeck-app/machine-core/src/storeFsFake.js';
import { RESET_FILE_NAME, admitOpToStore, installPolicyInStore, issueResetToken, readStoreLine, reconcileStore, type StoreCtx } from './policyStore.js';
import { NOW, block, entry, makeStoreFixture, rm, type StoreFixture } from './policyStoreFixture.js';

// Package 3: the real load and install paths on the generation store (policy-deltas-candidate.md 2.5, 2.7, 2.9, 12). The file system is the in-memory fake.

const DIR = '/cfg';
const fixtures: StoreFixture[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) rmSync(f.dir, { recursive: true, force: true });
});

function setup() {
  const fx = makeStoreFixture();
  fixtures.push(fx);
  const clock = { ms: NOW * 1000 };
  const fs = new FakeStoreFs(() => clock.ms);
  const env = fakeEnv('a', clock);
  const ctx: StoreCtx = { fs, env, dir: DIR, adminPublicKey: fx.adminPublicKey, targetUuid: fx.uuid, now: NOW };
  const path = (name: string): string => `${DIR}/${name}`;
  const put = (name: string, value: unknown): void => fs.seed(path(name), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
  const mirror = (version: number, highestSeen: number, gen?: number): void => put('policy-state.json', { v: 1, version, highestSeen, ...(gen === undefined ? {} : { gen }) });
  const generation = (gen: number, base: SignedPolicy | null, ops: SignedPolicyOp[] = [], over: Partial<GenerationRecord> = {}): void =>
    put(generationName(gen), { schema: 1, gen, version: base?.body.version ?? 0, highestSeen: base?.body.version ?? 0, base, ops, covered: [], resetsConsumed: [], admissions: [], deferred: [], ...over });
  const gens = (): string[] => fs.names(DIR).filter((n) => /^policy-store\.\d{10}\.json$/.test(n)).sort();
  const mirrorValue = (): { version: number; highestSeen: number; gen?: number } => JSON.parse(fs.read(path('policy-state.json')));
  return { fx, fs, env, ctx, path, put, mirror, generation, gens, mirrorValue };
}

describe('readStoreLine: which layout is in force and is it healthy', () => {
  it('an empty directory is the old layout with nothing to say', () => {
    const { ctx } = setup();
    expect(readStoreLine(ctx)).toEqual({ kind: 'old', notes: [] });
  });

  it('the old layout with a policy file stays the old layout (the store is never looked for beyond the listing)', () => {
    const { ctx, fx, put, mirror } = setup();
    put('policy.json', fx.policy(2, [entry('a')]));
    mirror(2, 2);
    expect(readStoreLine(ctx)).toEqual({ kind: 'old', notes: [] });
  });

  it('no policy file at all but the mirror says version 3: still old, with a store-missing note that names the fix', () => {
    const { ctx, mirror } = setup();
    mirror(3, 3);
    const line = readStoreLine(ctx);
    expect(line.kind).toBe('old');
    expect((line as { notes: string[] }).notes.join(' ')).toMatch(/version 3/);
    expect((line as { notes: string[] }).notes.join(' ')).toMatch(/sign one whole policy/);
  });

  it('a healthy store: the base, the ops, the floor', () => {
    const { ctx, fx, generation, mirror } = setup();
    const op = fx.op([rm('a')]);
    generation(1, fx.policy(2, [entry('a'), entry('b')]), [op]);
    mirror(2, 2, 1);
    const line = readStoreLine(ctx);
    expect(line).toMatchObject({ kind: 'store', gen: 1, floor: 2 });
    if (line.kind !== 'store') {
      throw new Error('not a store');
    }
    expect(line.store.base?.body.version).toBe(2);
    expect(line.store.ops.map((o) => o.body.id)).toEqual([op.body.id]);
    expect(line.warnings).toEqual([]);
  });

  it('a mirror without gen (an old build rewrote it) skips only the generation check', () => {
    const { ctx, fx, generation, mirror } = setup();
    generation(2, fx.policy(2, [entry('a')]));
    mirror(2, 2);
    expect(readStoreLine(ctx).kind).toBe('store');
  });

  it('the newest generation does not parse: store-damaged, naming the file, its digest, and the way out', () => {
    const { ctx, put, mirror, path } = setup();
    put(generationName(2), '{ not json');
    mirror(2, 2, 2);
    const line = readStoreLine(ctx);
    expect(line).toMatchObject({ kind: 'refused', code: 'store-damaged' });
    if (line.kind !== 'refused') {
      throw new Error('not refused');
    }
    expect(line.message).toContain(path(generationName(2)));
    expect(line.message).toMatch(/reset/);
    expect(line.damaged?.fileDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(line.floor).toBe(2);
  });

  it('a retained op that fails its signature puts NO policy in force and names the op id', () => {
    const { ctx, fx, generation, mirror } = setup();
    const good = fx.op([rm('a')]);
    const bad = { ...fx.op([rm('b')]), signature: good.signature };
    generation(1, fx.policy(1, [entry('a')]), [good, bad]);
    mirror(1, 1, 1);
    const line = readStoreLine(ctx);
    expect(line).toMatchObject({ kind: 'refused', code: 'store-damaged' });
    expect((line as { message: string }).message).toContain(bad.body.id);
    expect((line as { message: string }).message).not.toContain(good.body.id);
  });

  it('a base whose signature fails puts NO policy in force and names the file', () => {
    const { ctx, fx, generation, mirror } = setup();
    const p = fx.policy(1, [entry('a')]);
    generation(1, { ...p, body: { ...p.body, defaults: [entry('rm -rf /')] } });
    mirror(1, 1, 1);
    const line = readStoreLine(ctx);
    expect(line).toMatchObject({ kind: 'refused', code: 'store-damaged' });
    expect((line as { message: string }).message).toContain(generationName(1));
  });

  it('a deleted top generation is store-rolled-back (mirror gen 3, newest present 2), and says the lost restrictions are not in force', () => {
    const { ctx, fx, generation, mirror } = setup();
    generation(2, fx.policy(2, [entry('a')]));
    mirror(2, 2, 3);
    const line = readStoreLine(ctx);
    expect(line).toMatchObject({ kind: 'refused', code: 'store-rolled-back' });
    expect((line as { message: string }).message).toMatch(/NOT in force/);
  });

  it('a store below the mirror version is store-rolled-back too (a restored copy)', () => {
    const { ctx, fx, generation, mirror } = setup();
    generation(2, fx.policy(2, [entry('a')]));
    mirror(5, 5);
    expect(readStoreLine(ctx)).toMatchObject({ kind: 'refused', code: 'store-rolled-back' });
  });

  it('every generation deleted while the mirror knows a generation: store-missing, even with an old-name policy next to it', () => {
    const { ctx, fx, put, mirror } = setup();
    put('policy.json', fx.policy(2, [entry('a')]));
    mirror(2, 2, 4);
    const line = readStoreLine(ctx);
    expect(line).toMatchObject({ kind: 'refused', code: 'store-missing' });
    expect((line as { message: string }).message).toMatch(/sign one whole policy on version 2/);
  });

  it('an old-name base NEWER than the store base is the effective base; reconcile is needed', () => {
    const { ctx, fx, generation, put, mirror } = setup();
    generation(1, fx.policy(3, [entry('a')]));
    put('policy.json', fx.policy(4, [entry('b')]));
    mirror(3, 3, 1);
    const line = readStoreLine(ctx);
    if (line.kind !== 'store') {
      throw new Error('not a store');
    }
    expect(line.store.base?.body.version).toBe(4);
    expect(line.store.version).toBe(4);
    expect(line.legacy.reconcile).toBe(true);
  });

  it('a tie with DIFFERENT content: the store wins and a warning says the old-name file is archived at the next write', () => {
    const { ctx, fx, generation, put, mirror } = setup();
    generation(1, fx.policy(3, [entry('a')]));
    put('policy.json', fx.policy(3, [entry('other')]));
    mirror(3, 3, 1);
    const line = readStoreLine(ctx);
    if (line.kind !== 'store') {
      throw new Error('not a store');
    }
    expect(line.store.base?.body.defaults).toEqual([entry('a')]);
    expect(line.warnings.join(' ')).toMatch(/policy\.json/);
    expect(line.legacy.reconcile).toBe(true);
  });

  it('a tie with IDENTICAL content is no warning at all', () => {
    const { ctx, fx, generation, put, mirror } = setup();
    const p = fx.policy(3, [entry('a')]);
    generation(1, p);
    put('policy.json', p);
    mirror(3, 3, 1);
    const line = readStoreLine(ctx);
    if (line.kind !== 'store') {
      throw new Error('not a store');
    }
    expect(line.warnings).toEqual([]);
    expect(line.legacy.reconcile).toBe(true);
  });
});

describe('admitOpToStore: the first admitted op enters store mode', () => {
  it('commits generation 1 with the old base, the old maxima and the op, then removes the old names; the mirror gets gen 1', () => {
    const { ctx, fx, fs, put, mirror, gens, mirrorValue, path } = setup();
    put('policy.json', fx.policy(2, [entry('a'), entry('b')]));
    mirror(2, 5);
    const op = fx.op([rm('a')]);
    const r = admitOpToStore(ctx, op);
    expect(r).toMatchObject({ status: 'admitted', ack: true, entered: true, gen: 1 });
    expect(gens()).toEqual([generationName(1)]);
    expect(fs.exists(path('policy.json'))).toBe(false);
    const rec = JSON.parse(fs.read(path(generationName(1)))) as GenerationRecord;
    expect(rec).toMatchObject({ version: 2, highestSeen: 5 });
    expect((rec.base as SignedPolicy).body.version).toBe(2);
    expect(mirrorValue()).toMatchObject({ version: 2, highestSeen: 5, gen: 1 });
    const line = readStoreLine(ctx);
    expect(line.kind).toBe('store');
  });

  it('a policy with blocks (policy-deny.json) enters too, and that name is removed', () => {
    const { ctx, fx, fs, put, mirror, path } = setup();
    put('policy-deny.json', fx.policy(2, [entry('a')], { deny: [{ shell: 'sh', command: 'reboot' }] }));
    mirror(2, 2);
    expect(admitOpToStore(ctx, fx.op([rm('a')]))).toMatchObject({ status: 'admitted', entered: true });
    expect(fs.exists(path('policy-deny.json'))).toBe(false);
  });

  it('a target that never had a policy (mirror 0) enters with base null: nothing is allowed', () => {
    const { ctx, fx, fs, path } = setup();
    expect(admitOpToStore(ctx, fx.op([block('rm -rf')]))).toMatchObject({ status: 'admitted', entered: true });
    expect((JSON.parse(fs.read(path(generationName(1)))) as GenerationRecord).base).toBeNull();
  });

  it('the mirror says version 3 and nothing is on disk: deferred store-missing, NOTHING written (never a silent base:null store)', () => {
    const { ctx, fx, fs, mirror, gens } = setup();
    mirror(3, 3);
    const r = admitOpToStore(ctx, fx.op([rm('a')]));
    expect(r).toMatchObject({ status: 'deferred', reason: 'store-missing', ack: false });
    expect(r.message).toMatch(/sign one whole policy on version 3/);
    expect(gens()).toEqual([]);
    expect(fs.calls.some((c) => /^link \/cfg\/policy-store\.\d{10}\.json$/.test(c))).toBe(false);
  });

  it('a damaged old-layout policy refuses entering: deferred base-damaged with the reinstall fix, nothing written', () => {
    const { ctx, fx, put, mirror, gens } = setup();
    const p = fx.policy(2, [entry('a')]);
    put('policy.json', { ...p, body: { ...p.body, defaults: [entry('rm -rf /')] } });
    mirror(2, 2);
    const r = admitOpToStore(ctx, fx.op([rm('a')]));
    expect(r).toMatchObject({ status: 'deferred', reason: 'base-damaged', ack: false });
    expect(r.message).toMatch(/policy install|reinstall/);
    expect(gens()).toEqual([]);
  });

  it('the same op twice is a duplicate: acknowledged, no second generation', () => {
    const { ctx, fx, put, mirror, gens } = setup();
    put('policy.json', fx.policy(2, [entry('a')]));
    mirror(2, 2);
    const op = fx.op([rm('a')]);
    admitOpToStore(ctx, op);
    expect(admitOpToStore(ctx, op)).toMatchObject({ status: 'duplicate', ack: true, entered: false });
    expect(gens()).toEqual([generationName(1)]);
  });

  it('in store mode the next op is one more generation on the same base', () => {
    const { ctx, fx, put, mirror, gens } = setup();
    put('policy.json', fx.policy(2, [entry('a'), entry('b')]));
    mirror(2, 2);
    admitOpToStore(ctx, fx.op([rm('a')]));
    expect(admitOpToStore(ctx, fx.op([rm('b')]))).toMatchObject({ status: 'admitted', entered: false, gen: 2 });
    expect(gens()).toEqual([generationName(1), generationName(2)]);
  });

  it('a crash after the link and before the old names are removed: the store is authoritative, reconcile removes the old name silently, the retry is a duplicate', () => {
    const { ctx, fx, fs, put, mirror, path } = setup();
    const p = fx.policy(2, [entry('a')]);
    put('policy.json', p);
    mirror(2, 2);
    const op = fx.op([rm('a')]);
    fs.before('unlink', () => {
      throw new SimulatedCrash('removing policy.json');
    }, (f) => f.endsWith('policy.json'));
    expect(() => admitOpToStore(ctx, op)).toThrow(/simulated crash/);
    expect(fs.exists(path('policy.json'))).toBe(true);
    const line = readStoreLine(ctx);
    if (line.kind !== 'store') {
      throw new Error('not a store');
    }
    expect(line.warnings).toEqual([]);
    expect(reconcileStore(ctx)).toMatchObject({ committed: false, removed: [path('policy.json')] });
    expect(fs.exists(path('policy.json'))).toBe(false);
    expect(admitOpToStore(ctx, op)).toMatchObject({ status: 'duplicate' });
  });
});

describe('reconcileStore: an old build installed a whole policy under the old name', () => {
  it('a newer old-name base is committed as a new generation (ops unchanged), then the old name is removed', () => {
    const { ctx, fx, fs, put, mirror, gens, path } = setup();
    put('policy.json', fx.policy(2, [entry('a'), entry('b')]));
    mirror(2, 2);
    const op = fx.op([rm('a')]);
    admitOpToStore(ctx, op);
    put('policy.json', fx.policy(3, [entry('a'), entry('b'), entry('c')]));
    const r = reconcileStore(ctx);
    expect(r).toMatchObject({ committed: true, removed: [path('policy.json')] });
    expect(gens()).toEqual([generationName(1), generationName(2)]);
    const line = readStoreLine(ctx);
    if (line.kind !== 'store') {
      throw new Error('not a store');
    }
    expect(line.store.base?.body.version).toBe(3);
    expect(line.store.ops.map((o) => o.body.id)).toEqual([op.body.id]);
    expect(fs.exists(path('policy.json'))).toBe(false);
  });

  it('a tie with different content archives the old-name file (never deleted) and says so', () => {
    const { ctx, fx, fs, put, mirror, path } = setup();
    put('policy.json', fx.policy(2, [entry('a')]));
    mirror(2, 2);
    admitOpToStore(ctx, fx.op([rm('zzz')]));
    put('policy.json', fx.policy(2, [entry('other')]));
    const r = reconcileStore(ctx);
    expect(r.committed).toBe(false);
    expect(r.archived).toEqual([path('policy.json.archived-v2')]);
    expect(r.warnings.join(' ')).toMatch(/policy\.json/);
    expect(fs.exists(path('policy.json'))).toBe(false);
    expect(fs.exists(path('policy.json.archived-v2'))).toBe(true);
  });

  it('nothing to reconcile: nothing is written', () => {
    const { ctx, fx, fs, put, mirror } = setup();
    put('policy.json', fx.policy(2, [entry('a')]));
    mirror(2, 2);
    admitOpToStore(ctx, fx.op([rm('a')]));
    const before = fs.calls.length;
    expect(reconcileStore(ctx)).toMatchObject({ committed: false, removed: [], archived: [] });
    expect(fs.calls.slice(before).some((c) => /^(link|unlink|createFileSynced|writeFileAtomic) /.test(c))).toBe(false);
  });
});

describe('installPolicyInStore: whole policies on a target in store mode', () => {
  function entered() {
    const s = setup();
    s.put('policy.json', s.fx.policy(2, [entry('a'), entry('b')]));
    s.mirror(2, 2);
    const op = s.fx.op([rm('a')]);
    admitOpToStore(s.ctx, op);
    return { ...s, op };
  }

  it('commits a new generation, keeps the retained op on top, and raises the mirror AFTER the commit', () => {
    const s = entered();
    const r = installPolicyInStore(s.ctx, s.fx.policy(3, [entry('a'), entry('b'), entry('c')]));
    expect(r).toMatchObject({ kind: 'installed', gen: 2 });
    expect(r.body.version).toBe(3);
    expect(s.mirrorValue()).toMatchObject({ version: 3, highestSeen: 3, gen: 2 });
    const line = readStoreLine(s.ctx);
    if (line.kind !== 'store') {
      throw new Error('not a store');
    }
    expect(line.store.ops).toHaveLength(1);
    const link = s.fs.calls.indexOf(`link ${s.path(generationName(2))}`);
    const mirrorWrite = s.fs.calls.lastIndexOf(`writeFileAtomic ${s.path('policy-state.json')}`);
    expect(link).toBeGreaterThan(-1);
    expect(mirrorWrite).toBeGreaterThan(link);
  });

  it('a policy equal to the base is already installed: no new generation', () => {
    const s = entered();
    const p3 = s.fx.policy(3, [entry('a'), entry('b')]);
    installPolicyInStore(s.ctx, p3);
    expect(installPolicyInStore(s.ctx, p3)).toMatchObject({ kind: 'already-installed' });
    expect(s.gens()).toHaveLength(2);
  });

  it('a stale base is refused with the usual message and nothing is written', () => {
    const s = entered();
    expect(() => installPolicyInStore(s.ctx, s.fx.policy(2, [entry('z')], { baseVersion: 1 }))).toThrow(/policy refused \((stale-base|rollback)\)/);
    expect(s.gens()).toHaveLength(1);
  });

  it('a policy on the effective base of a newer old-name file applies (reconciled first), a policy on the older base is refused', () => {
    const s = entered();
    s.put('policy.json', s.fx.policy(3, [entry('a'), entry('b')]));
    expect(() => installPolicyInStore(s.ctx, s.fx.policy(3, [entry('x')]))).toThrow(/policy refused/);
    const r = installPolicyInStore(s.ctx, s.fx.policy(4, [entry('a'), entry('b'), entry('c')]));
    expect(r.body.version).toBe(4);
    expect(s.fs.exists(s.path('policy.json'))).toBe(false);
  });

  it('the floor is max(store, mirror): a version the mirror already saw is refused even if the store never did', () => {
    const s = entered();
    s.mirror(2, 9, 1);
    expect(() => installPolicyInStore(s.ctx, s.fx.policy(3, [entry('a')]))).toThrow(/policy refused \(rollback\)/);
  });

  it('a deleted top generation: a whole policy on the mirror version recovers, in a generation ABOVE the lost one', () => {
    const s = entered();
    s.mirror(2, 2, 5);
    expect(readStoreLine(s.ctx)).toMatchObject({ kind: 'refused', code: 'store-rolled-back' });
    const r = installPolicyInStore(s.ctx, s.fx.policy(3, [entry('a'), entry('b')]));
    expect(r.gen).toBe(6);
    expect(readStoreLine(s.ctx).kind).toBe('store');
  });

  it('a damaged store refuses an ordinary policy, naming the file and the reset path', () => {
    const s = entered();
    s.put(generationName(1), 'garbage');
    expect(() => installPolicyInStore(s.ctx, s.fx.policy(3, [entry('a')]))).toThrow(/store-damaged[\s\S]*reset/);
  });
});

describe('the signed reset of a damaged store', () => {
  function damaged() {
    const s = setup();
    s.put('policy.json', s.fx.policy(2, [entry('a'), entry('b')]));
    s.mirror(2, 2);
    admitOpToStore(s.ctx, s.fx.op([rm('a')]));
    s.fs.remove(s.path(generationName(1)));
    s.put(generationName(1), '{ torn');
    s.mirror(2, 7, 1);
    return s;
  }

  it('issues a token bound to the digest of the damaged file and to the floor, in policy-store.reset.json', () => {
    const s = damaged();
    const r = issueResetToken(s.ctx);
    if (r.state !== 'issued') {
      throw new Error(`not issued: ${r.state}`);
    }
    expect(r.resetBase).toBe(7);
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(JSON.parse(s.fs.read(s.path(RESET_FILE_NAME)))).toMatchObject({ token: r.token, fileDigest: r.fileDigest, resetBase: 7 });
  });

  it('a clean store needs no reset: no file is written', () => {
    const s = setup();
    s.generation(1, s.fx.policy(1, [entry('a')]));
    s.mirror(1, 1, 1);
    expect(issueResetToken(s.ctx)).toMatchObject({ state: 'not-needed' });
    expect(s.fs.exists(s.path(RESET_FILE_NAME))).toBe(false);
  });

  it('a reset policy: COPIES the damaged file, publishes ONE generation above every name, consumes the token, drops the ops', () => {
    const s = damaged();
    const issued = issueResetToken(s.ctx);
    if (issued.state !== 'issued') {
      throw new Error('not issued');
    }
    const damagedBytes = s.fs.read(s.path(generationName(1)));
    const p = s.fx.policy(8, [entry('c')], { baseVersion: 7, resets: issued.token });
    const r = installPolicyInStore(s.ctx, p);
    expect(r).toMatchObject({ kind: 'installed', gen: 2 });
    const archives = s.fs.names(DIR).filter((n) => /^policy-store\.archived-.*\.json$/.test(n));
    expect(archives).toHaveLength(1);
    expect(s.fs.read(s.path(archives[0] as string))).toBe(damagedBytes);
    expect(s.fs.exists(s.path(generationName(1)))).toBe(true);
    const rec = JSON.parse(s.fs.read(s.path(generationName(2)))) as GenerationRecord;
    expect(rec).toMatchObject({ version: 8, highestSeen: 8, ops: [], resetsConsumed: [issued.token] });
    expect(readStoreLine(s.ctx).kind).toBe('store');
    expect(installPolicyInStore(s.ctx, p)).toMatchObject({ kind: 'already-installed' });
  });

  it('a mirror that saw a higher generation than the damaged file: the reset lands above it', () => {
    const s = damaged();
    s.mirror(2, 7, 4);
    const issued = issueResetToken(s.ctx);
    if (issued.state !== 'issued') {
      throw new Error('not issued');
    }
    const r = installPolicyInStore(s.ctx, s.fx.policy(8, [entry('c')], { baseVersion: 7, resets: issued.token }));
    expect(r.gen).toBe(5);
  });

  it('a crash before the link leaves the damaged file and the valid token: the re-sent policy applies', () => {
    const s = damaged();
    const issued = issueResetToken(s.ctx);
    if (issued.state !== 'issued') {
      throw new Error('not issued');
    }
    const p = s.fx.policy(8, [entry('c')], { baseVersion: 7, resets: issued.token });
    s.fs.before('link', () => {
      throw new SimulatedCrash('link');
    }, (f) => f.endsWith(generationName(2)));
    expect(() => installPolicyInStore(s.ctx, p)).toThrow(/simulated crash/);
    expect(s.fs.exists(s.path(generationName(2)))).toBe(false);
    expect(installPolicyInStore(s.ctx, p)).toMatchObject({ kind: 'installed' });
  });

  it('a token for a file that changed since is reset-stale, nothing is written', () => {
    const s = damaged();
    const issued = issueResetToken(s.ctx);
    if (issued.state !== 'issued') {
      throw new Error('not issued');
    }
    s.fs.remove(s.path(generationName(1)));
    s.put(generationName(1), '{ torn differently');
    expect(() => installPolicyInStore(s.ctx, s.fx.policy(8, [entry('c')], { baseVersion: 7, resets: issued.token }))).toThrow(/policy refused \(reset-stale\)/);
    expect(s.gens()).toEqual([generationName(1)]);
  });

  it('a reset on a store that verifies clean is reset-not-needed', () => {
    const s = setup();
    s.generation(1, s.fx.policy(1, [entry('a')]));
    s.mirror(1, 1, 1);
    expect(() => installPolicyInStore(s.ctx, s.fx.policy(2, [entry('c')], { baseVersion: 1, resets: 'A'.repeat(22) }))).toThrow(/policy refused \(reset-not-needed\)/);
  });
});
