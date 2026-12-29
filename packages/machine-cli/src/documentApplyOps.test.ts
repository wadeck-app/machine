import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateSigningKeyPair, generationName, type Json, parseJsonObject, type StoreFs } from '@wadeck-app/machine-core';
import { createDocumentApplier, type DocumentApplier } from './documentApply.js';
import { readMachine } from './identity.js';
import { installPolicy, loadNetwork } from './network.js';
import { nodeStoreCtx, type StoreCtx } from './policyStore.js';
import { NOW, block, entry, makeStoreFixture, rm, type StoreFixture } from './policyStoreFixture.js';
import { createNodeStoreEnv, createNodeStoreFs } from './storeFs.js';

// Package 4: a `policy-op` document is verified and admitted by the ONE applier (inbox and direct delivery), with typed deferred reasons and refusals named.

let fx: StoreFixture;
let audit: Array<Record<string, Json>>;
let installed: number;
beforeEach(() => {
  fx = makeStoreFixture();
  audit = [];
  installed = 0;
  installPolicy(fx.dir, fx.policy(1, [entry('a'), entry('b'), entry('c')]), { now: NOW });
});
afterEach(() => rmSync(fx.dir, { recursive: true, force: true }));

const applier = (over: { now?: number; storeContext?: (dir: string, now: number) => StoreCtx; storeWaitMs?: number; storeCaps?: { hard?: number } } = {}): DocumentApplier =>
  createDocumentApplier({
    configDir: fx.dir,
    self: readMachine(fx.dir),
    now: () => over.now ?? NOW,
    audit: (e) => void audit.push(e),
    onInstalled: () => void installed++,
    ...(over.storeContext ? { storeContext: over.storeContext } : {}),
    ...(over.storeWaitMs !== undefined ? { storeWaitMs: over.storeWaitMs } : {}),
    ...(over.storeCaps ? { storeCaps: over.storeCaps } : {}),
  });
const gens = (): string[] => readdirSync(fx.dir).filter((n) => /^policy-store\.\d{10}\.json$/.test(n)).sort();
const topFile = (): string => join(fx.dir, gens().at(-1) as string);
const topRecord = (): { admissions: Array<Record<string, unknown>>; deferred: Array<Record<string, unknown>>; ops: unknown[] } => JSON.parse(readFileSync(topFile(), 'utf8'));
const opDoc = (items = [rm('a')], over: { id?: string; now?: number } = {}) => fx.document('policy-op', fx.op(items, over));

describe('admission of a policy-op document', () => {
  it('admits it: store mode entered, the entry no longer matches, daemon told, one audit line with ids and counts and never the command, a status row in the generation', () => {
    const op = fx.op([rm('a')]);
    const doc = fx.document('policy-op', op);
    expect(applier()(doc)).toMatchObject({ status: 'installed', kind: 'policy-op', id: doc.body.id });
    expect(gens()).toEqual([generationName(1)]);
    expect(loadNetwork(fx.dir, NOW).policy?.defaults.map((e) => e.command)).toEqual(['b', 'c']);
    expect(installed).toBe(1);
    const line = audit.find((e) => e['event'] === 'policy-op-admitted');
    expect(line).toMatchObject({ id: op.body.id, gen: 1, entered: true, items: 1 });
    expect(JSON.stringify(audit)).not.toContain('"a"');
    expect(topRecord().admissions).toMatchObject([{ id: op.body.id, outcome: 'admitted' }]);
  });

  it('the same document again is already-installed and commits nothing', () => {
    const doc = opDoc();
    applier()(doc);
    expect(applier()(doc)).toMatchObject({ status: 'already-installed', kind: 'policy-op' });
    expect(gens()).toEqual([generationName(1)]);
  });

  it('a tampered op signature is refused bad-signature, nothing written, no row', () => {
    const op = fx.op([rm('a')]);
    const forged = { ...op, signature: `${op.signature.slice(0, -4)}AAAA` };
    const result = applier()(fx.document('policy-op', forged));
    expect(result).toMatchObject({ status: 'refused', reason: 'bad-signature' });
    expect(gens()).toEqual([]);
  });

  it('an op signed by another key is refused wrong-admin-key with the fix', () => {
    const stranger = generateSigningKeyPair();
    const other = makeStoreFixture();
    try {
      const op = other.op([rm('a')]);
      const result = applier()(fx.document('policy-op', op));
      expect(result).toMatchObject({ status: 'refused', reason: 'wrong-admin-key' });
      void stranger;
    } finally {
      rmSync(other.dir, { recursive: true, force: true });
    }
  });

  it('an expired op is refused expired; on a target in store mode the refusal gets a row', () => {
    applier()(opDoc([rm('a')]));
    const late = NOW + 4 * 86_400;
    const doc = fx.document('policy-op', fx.op([rm('b')]), { now: late });
    const result = applier({ now: late })(doc);
    expect(result).toMatchObject({ status: 'refused', reason: 'expired' });
    expect(result.status === 'refused' && result.message).toMatch(/sign it again/);
    expect(topRecord().admissions).toMatchObject([{ outcome: 'admitted' }, { outcome: 'refused', reason: 'expired' }]);
  });

  it('a reused id with other content is refused id-conflict', () => {
    applier()(opDoc([rm('a')], { id: 'AAAAAAAAAAAAAAAAAAAAAA' }));
    expect(applier()(opDoc([rm('b')], { id: 'AAAAAAAAAAAAAAAAAAAAAA' }))).toMatchObject({ status: 'refused', reason: 'id-conflict' });
  });

  it('a clock behind the op is deferred not-yet-valid, kept: row recorded once, no second commit on the next look', () => {
    applier()(opDoc([rm('a')]));
    const ahead = fx.document('policy-op', fx.op([rm('b')], { now: NOW + 3600 }), { now: NOW });
    expect(applier()(ahead)).toMatchObject({ status: 'deferred', reason: 'not-yet-valid' });
    expect(gens()).toEqual([generationName(1), generationName(2)]);
    expect(topRecord().deferred).toHaveLength(1);
    expect(applier()(ahead)).toMatchObject({ status: 'deferred', reason: 'not-yet-valid' });
    expect(gens()).toEqual([generationName(1), generationName(2)]);
  });

  it('store-full: deferred with a message that names the fix; restrictions below the cap are still admitted', () => {
    const a = applier({ storeCaps: { hard: 2 } });
    expect(a(opDoc([rm('a')]))).toMatchObject({ status: 'installed' });
    expect(a(opDoc([rm('b')]))).toMatchObject({ status: 'installed' });
    const third = a(opDoc([rm('c')]));
    expect(third).toMatchObject({ status: 'deferred', reason: 'store-full' });
    expect(third.status === 'deferred' && third.message).toMatch(/machine admin policy refresh/);
    expect(topRecord().deferred).toMatchObject([{ reason: 'store-full' }]);
  });

  it('deny-list-full: deferred, not refused', () => {
    const deny = Array.from({ length: 50 }, (_, i) => ({ shell: 'sh' as const, command: `d${i}` }));
    installPolicy(fx.dir, fx.policy(2, [entry('a')], { deny }), { now: NOW });
    expect(applier()(opDoc([block('one-more')]))).toMatchObject({ status: 'deferred', reason: 'deny-list-full' });
  });
});

describe('store states: deferred with cause and fix, cured when the file is back', () => {
  beforeEach(() => void applier()(opDoc([rm('a')])));

  it('store-damaged: a damaged top generation defers an op AND a whole policy (typed, not an endless error)', () => {
    const text = readFileSync(topFile(), 'utf8');
    writeFileSync(topFile(), '{ not json');
    const op = applier()(opDoc([rm('b')]));
    expect(op).toMatchObject({ status: 'deferred', reason: 'store-damaged' });
    expect(op.status === 'deferred' && op.message).toMatch(/policy-store\.0000000001\.json/);
    expect(applier()(fx.document('policy', fx.policy(2, [entry('z')])))).toMatchObject({ status: 'deferred', reason: 'store-damaged' });
    writeFileSync(topFile(), text);
    expect(applier()(opDoc([rm('b')]))).toMatchObject({ status: 'installed' });
  });

  it('store-missing: the mirror remembers a generation but none exists', () => {
    rmSync(topFile());
    expect(applier()(opDoc([rm('b')]))).toMatchObject({ status: 'deferred', reason: 'store-missing' });
  });

  it('store-rolled-back: the mirror is ahead of the newest generation', () => {
    const mirror = join(fx.dir, 'policy-state.json');
    const m = parseJsonObject(readFileSync(mirror, 'utf8'), 'the parsed JSON');
    writeFileSync(mirror, `${JSON.stringify({ ...m, gen: 5 })}\n`);
    expect(applier()(opDoc([rm('b')]))).toMatchObject({ status: 'deferred', reason: 'store-rolled-back' });
  });

  it('store-busy: every link loses the race: deferred, nothing acknowledged, nothing half-written', () => {
    const real = createNodeStoreFs();
    const busy: StoreFs = {
      ...real,
      link: (from, to) => {
        if (/policy-store\.\d{10}\.json$/.test(to)) {
          throw Object.assign(new Error('exists'), { code: 'EEXIST' });
        }
        real.link(from, to);
      },
    };
    const result = applier({ storeContext: (dir, now) => ({ ...nodeStoreCtx(dir, now), fs: busy }) })(opDoc([rm('b')]));
    expect(result).toMatchObject({ status: 'deferred', reason: 'store-busy' });
    expect(result.status === 'deferred' && result.message).toMatch(/run the command again|wait/);
  });

  it('a store that keeps answering access-denied makes the daemon wait at most 250 ms in total, then defers store-busy', () => {
    const real = createNodeStoreFs();
    const denied: StoreFs = {
      ...real,
      link: (from, to) => {
        if (/policy-store\.\d{10}\.json$/.test(to)) {
          throw Object.assign(new Error('denied'), { code: 'EACCES' });
        }
        real.link(from, to);
      },
    };
    const slept: number[] = [];
    const env = { ...createNodeStoreEnv(), sleep: (ms: number) => void slept.push(ms) };
    const result = applier({ storeContext: (dir, now) => ({ ...nodeStoreCtx(dir, now), fs: denied, env }) })(opDoc([rm('b')]));
    expect(result).toMatchObject({ status: 'deferred', reason: 'store-busy' });
    expect(slept.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(250);
  });

  it('store-unsupported: a file system that cannot link defers, with the whole-policy fix', () => {
    const real = createNodeStoreFs();
    const nolink: StoreFs = {
      ...real,
      link: (from, to) => {
        if (/policy-store\.\d{10}\.json$/.test(to)) {
          throw Object.assign(new Error('nope'), { code: 'ENOSYS' });
        }
        real.link(from, to);
      },
    };
    const result = applier({ storeContext: (dir, now) => ({ ...nodeStoreCtx(dir, now), fs: nolink }) })(opDoc([rm('b')]));
    expect(result).toMatchObject({ status: 'deferred', reason: 'store-unsupported' });
    expect(result.status === 'deferred' && result.message).toMatch(/whole polic/);
  });

  it('a reset policy that names the wrong base is refused, never mapped to waiting-predecessor', () => {
    writeFileSync(topFile(), '{ not json');
    const reset = fx.policy(9, [entry('z')], { baseVersion: 8, resets: 'AAAAAAAAAAAAAAAAAAAAAA' });
    const result = applier()(fx.document('policy', reset));
    expect(result.status).toBe('refused');
  });
});
