import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildReads, generationName, policyOpDigest, deriveOpStatus } from '@wadeck-app/machine-core';
import { installPolicy } from './network.js';
import { modeFileContent, policyModeFile } from './policyMode.js';
import { readOpStatusView } from './opStatusView.js';
import { readPolicyOpsSource } from './policyReadView.js';
import { admitOpToStore, nodeStoreCtx, RESET_FILE_NAME } from './policyStore.js';
import { NOW, entry, makeStoreFixture, rm, type StoreFixture } from './policyStoreFixture.js';

// What the daemon extracts from its store for `op-status` and for the restrictions read of `policy-read` (packages 5): the real files, the real loader.

let fx: StoreFixture;
beforeEach(() => {
  fx = makeStoreFixture();
});
afterEach(() => rmSync(fx.dir, { recursive: true, force: true }));

const ctx = (caps?: { hard?: number }) => ({ ...nodeStoreCtx(fx.dir, NOW), ...(caps === undefined ? {} : { caps }) });
const old = (): void => {
  installPolicy(fx.dir, fx.policy(1, [entry('a'), entry('b'), entry('c')]), { now: NOW });
  installPolicy(fx.dir, fx.policy(2, [entry('a'), entry('b'), entry('c')]), { now: NOW });
};
const enter = (id = 'one'): string => {
  old();
  const op = fx.op([rm('a')], { id: id.padStart(22, '0') });
  expect(admitOpToStore(ctx(), op)).toMatchObject({ status: 'admitted', entered: true });
  return op.body.id;
};

describe('readOpStatusView', () => {
  it('a target that never admitted an op is old-layout, and every id is unknown (no status row exists)', () => {
    old();
    const view = readOpStatusView(fx.dir);
    expect(view.store).toBe('old-layout');
    expect(deriveOpStatus(view, ['x'.repeat(22)])[0]?.state).toBe('unknown');
  });
  it('a bare directory (no admin pin, no identity) is old-layout, not an error', () => {
    rmSync(join(fx.dir, 'admin.json'), { force: true });
    expect(readOpStatusView(fx.dir).store).toBe('old-layout');
  });
  it('a retained op is admitted, the count is the retained ops', () => {
    const id = enter();
    const view = readOpStatusView(fx.dir);
    expect(view.store).toBe('ok');
    expect(deriveOpStatus(view, [id])[0]?.state).toBe('admitted');
    expect(view.retained).toEqual([id]);
  });
  it('an op named by a whole policy is lifted', () => {
    const id = enter();
    const op = fx.op([rm('b')], { id: 'two'.padStart(22, '0') });
    admitOpToStore(ctx(), op);
    const reads = buildReads({ retained: [op] });
    installPolicy(fx.dir, fx.policy(3, [entry('a'), entry('b'), entry('c')], { reads: reads?.reads }), { now: NOW });
    const view = readOpStatusView(fx.dir);
    expect(deriveOpStatus(view, [id, op.body.id]).map((e) => e.state)).toEqual(['admitted', 'lifted']);
    expect(policyOpDigest(op)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('an expired op is refused:expired, a held op is deferred:<reason>', () => {
    enter();
    const expired = fx.op([rm('b')], { id: 'old'.padStart(22, '0'), now: NOW - 10 * 86_400 });
    expect(admitOpToStore(ctx(), expired)).toMatchObject({ status: 'refused', reason: 'expired' });
    const held = fx.op([rm('c')], { id: 'held'.padStart(22, '0') });
    expect(admitOpToStore(ctx({ hard: 1 }), held)).toMatchObject({ status: 'deferred', reason: 'store-full' });
    const view = readOpStatusView(fx.dir);
    expect(deriveOpStatus(view, [expired.body.id, held.body.id]).map((e) => e.state)).toEqual(['refused:expired', 'deferred:store-full']);
  });
  it('a damaged newest generation answers store damaged and everything unknown', () => {
    const id = enter();
    writeFileSync(join(fx.dir, generationName(1)), '{ torn');
    const view = readOpStatusView(fx.dir);
    expect(view.store).toBe('damaged');
    expect(deriveOpStatus(view, [id])[0]?.state).toBe('unknown');
  });
  it('a deleted top generation is rolled-back, a deleted store is missing', () => {
    enter();
    admitOpToStore(ctx(), fx.op([rm('b')], { id: 'x2'.padStart(22, '0') }));
    rmSync(join(fx.dir, generationName(2)));
    expect(readOpStatusView(fx.dir).store).toBe('rolled-back');
    rmSync(join(fx.dir, generationName(1)));
    expect(readOpStatusView(fx.dir).store).toBe('missing');
  });
});

describe('readPolicyOpsSource', () => {
  it('local mode: the plain line, no restrictions section', () => {
    const local = fx.policy(1, [entry('a')]);
    void local;
    writeFileSync(policyModeFile(fx.dir), modeFileContent({ mode: 'local', localPublicKey: fx.adminPublicKey, localKeyId: fx.adminKeyId, since: NOW }));
    expect(readPolicyOpsSource(fx.dir)).toEqual({ kind: 'plain', line: { mode: 'local', version: 0, highestSeen: 0 } });
  });
  it('old layout: the document and the counters, level 1, generation 0, no op', () => {
    old();
    const s = readPolicyOpsSource(fx.dir);
    expect(s).toMatchObject({ kind: 'page', line: { mode: 'admin', version: 2, highestSeen: 2 }, ops: { state: 'old-layout', opsLevel: 1, gen: 0, retained: [] } });
  });
  it('a machine with no policy at all is an old layout at version 0', () => {
    expect(readPolicyOpsSource(fx.dir)).toMatchObject({ kind: 'page', line: { version: 0 }, ops: { state: 'old-layout', retained: [] } });
  });
  it('store mode: the effective base, the floor, the generation and the retained signed ops', () => {
    const id = enter();
    const s = readPolicyOpsSource(fx.dir);
    expect(s).toMatchObject({ kind: 'page', line: { mode: 'admin', version: 2, highestSeen: 2 }, ops: { state: 'ok', opsLevel: 1, gen: 1 } });
    if (s.kind !== 'page') {
      throw new Error('not a page');
    }
    expect(s.ops.retained.map((o) => o.body.id)).toEqual([id]);
    expect(s.line.document?.body.version).toBe(2);
  });
  it('a covered op is not retained any more', () => {
    enter();
    const op = fx.op([rm('b')], { id: 'two'.padStart(22, '0') });
    admitOpToStore(ctx(), op);
    installPolicy(fx.dir, fx.policy(3, [entry('a'), entry('b'), entry('c')], { reads: buildReads({ retained: [op] })?.reads }), { now: NOW });
    const s = readPolicyOpsSource(fx.dir);
    if (s.kind !== 'page') {
      throw new Error('not a page');
    }
    expect(s.ops.retained.map((o) => o.body.id)).toEqual(['one'.padStart(22, '0')]);
  });
  it('a damaged store: unusable with the cause, the floor and a reset token written to the reset file', () => {
    enter();
    writeFileSync(join(fx.dir, generationName(1)), '{ torn');
    const s = readPolicyOpsSource(fx.dir);
    if (s.kind !== 'unusable') {
      throw new Error(`not unusable: ${JSON.stringify(s)}`);
    }
    expect(s).toMatchObject({ state: 'damaged', opsLevel: 1, floor: 2 });
    expect(s.message).toMatch(/policy-store\.0000000001\.json/);
    expect(s.reset).toMatchObject({ resetBase: 2 });
    expect(JSON.parse(readFileSync(join(fx.dir, RESET_FILE_NAME), 'utf8')).token).toBe(s.reset?.token);
  });
  it('rolled-back and missing are unusable and carry no token', () => {
    enter();
    admitOpToStore(ctx(), fx.op([rm('b')], { id: 'x2'.padStart(22, '0') }));
    rmSync(join(fx.dir, generationName(2)));
    expect(readPolicyOpsSource(fx.dir)).toMatchObject({ kind: 'unusable', state: 'rolled-back' });
    rmSync(join(fx.dir, generationName(1)));
    const s = readPolicyOpsSource(fx.dir);
    expect(s).toMatchObject({ kind: 'unusable', state: 'missing' });
    expect((s as { reset?: unknown }).reset).toBeUndefined();
  });
});
