import { describe, expect, it } from 'vitest';
import type { LogApplier } from './logService.js';
import { makeTestCluster, waitFor, type TestCluster } from './logTestCluster.js';

// MACH-283: the persistent "divergent since entry N" marker. Only m2 fails the commands of the topics below; the others apply them.
const extra = (id: string): Record<string, LogApplier> => ({
  boom: { apply: () => { if (id === 'm2') throw new Error('disk full'); } },
  old: { apply: () => (id === 'm2' ? { kind: 'unsupported', reason: 'needs tool 2', fix: 'update the tool on this machine' } : undefined) },
  refuse: { apply: () => ({ kind: 'refused', reason: 'no such task' }) },
});

async function submit(c: TestCluster, topic: string): Promise<void> {
  const { id } = await c.m('m1').node.submit({ topic, args: {} });
  await waitFor(() => c.ids.every((i) => c.m(i).node.result(id).index !== undefined), `${topic} ended on all`);
}

describe('divergent marker of the ordered log', () => {
  it('is set by the FIRST failed apply only, on that machine only, and never moved', async () => {
    const c = makeTestCluster(3, { extraAppliers: extra });
    await submit(c, 'refuse');
    await submit(c, 'demo');
    expect((await c.m('m2').node.status()).divergentSince).toBeUndefined();
    await submit(c, 'boom');
    await submit(c, 'old');
    const marker = (await c.m('m2').node.status()).divergentSince;
    expect(marker).toMatchObject({ index: 3, cause: expect.stringContaining('disk full') });
    expect(marker?.fix).toContain('machine distribute status --acknowledge');
    expect(marker?.fix).toContain('no resync');
    expect(c.m('m2').appliedStore.state.divergentSince).toEqual(marker);
    expect((await c.m('m1').node.status()).divergentSince).toBeUndefined();
    expect(c.m('m2').node.result((await c.m('m2').stores.decided.get(3))!.value.command.proposalId).divergent).toEqual(marker);
  });

  it('is set by an unsupported apply, with the fix of the applier', async () => {
    const c = makeTestCluster(3, { extraAppliers: extra });
    await submit(c, 'old');
    expect((await c.m('m2').node.status()).divergentSince).toMatchObject({ index: 1, cause: 'needs tool 2', fix: expect.stringContaining('update the tool on this machine') });
  });

  it('is warned at start, survives a restart, and is cleared by acknowledge (also across a restart)', async () => {
    const c = makeTestCluster(3, { extraAppliers: extra });
    await submit(c, 'boom');
    c.restart('m2');
    expect(c.logs.some((l) => l.startsWith('m2: [warn] ordered log: this machine is DIVERGENT since entry 1: ') && l.includes('disk full') && l.includes('. Fix: '))).toBe(true);
    const cleared = c.m('m2').node.acknowledge();
    expect(cleared).toMatchObject({ index: 1 });
    expect(c.m('m2').node.acknowledge()).toBeUndefined();
    c.logs.length = 0;
    c.restart('m2');
    expect((await c.m('m2').node.status()).divergentSince).toBeUndefined();
    expect(c.logs.some((l) => l.includes('DIVERGENT'))).toBe(false);
  });

  it('status carries the newest note of a done command (a slow tool)', async () => {
    const c = makeTestCluster(3, { extraAppliers: () => ({ slow: { apply: () => ({ kind: 'done', note: 'slow: x' }) } }) });
    await submit(c, 'demo');
    await submit(c, 'slow');
    await submit(c, 'demo');
    expect(await c.m('m1').node.status()).toEqual({ applied: 3, decided: 3, lastNote: { index: 2, note: 'slow: x' } });
  });
  it('status says how far the apply is behind the decided log', async () => {
    const c = makeTestCluster(3, { extraAppliers: extra });
    await submit(c, 'demo');
    expect(await c.m('m1').node.status()).toEqual({ applied: 1, decided: 1 });
  });
});

describe('divergent marker derived from the results (MACH-320)', () => {
  const oldFailed = { index: 2, state: 'failed' as const, reason: 'disk full', fix: 'repair it' };

  it('a failed result written by a build without the marker is divergent at read time, on status and on result', async () => {
    const c = makeTestCluster(3, { startAll: false });
    // state of a build that did not set the marker: a failed result, no divergentSince
    c.m('m2').appliedStore.state = { applied: 3, results: { a: { index: 1, state: 'done' }, b: oldFailed, c: { index: 3, state: 'failed', reason: 'later', fix: 'x' } } };
    c.restart('m2');
    const marker = (await c.m('m2').node.status()).divergentSince;
    expect(marker).toMatchObject({ index: 2, cause: 'disk full' });
    // pinned one-line fix: the cause is in the warning, the applier fix stays in `result <id>`
    expect(marker?.fix).toBe('If the tool state is fine since then (a later command of the tool succeeded): machine distribute status --acknowledge. Otherwise repair the state of the tool on this machine first: a failed command is never replayed here');
    expect(marker?.fix).not.toContain('repair it');
    expect(c.m('m2').node.result('a').divergent).toEqual(marker);
    expect(c.logs.some((l) => l.includes('DIVERGENT since entry 2'))).toBe(true);
  });

  it('acknowledge clears it for good: the old failed results do not bring it back, a NEW failure does', async () => {
    const c = makeTestCluster(3, { extraAppliers: extra });
    await submit(c, 'boom');
    // what an older build wrote: the failed result without the marker
    const { divergentSince: _marker, ...old } = c.m('m2').appliedStore.state;
    c.m('m2').appliedStore.state = old;
    c.restart('m2');
    expect((await c.m('m2').node.status()).divergentSince).toMatchObject({ index: 1 });
    expect(c.m('m2').node.acknowledge()).toMatchObject({ index: 1 });
    expect((await c.m('m2').node.status()).divergentSince).toBeUndefined();
    c.restart('m2');
    expect((await c.m('m2').node.status()).divergentSince).toBeUndefined();
    expect(c.m('m2').node.acknowledge()).toBeUndefined();
    await submit(c, 'boom');
    expect((await c.m('m2').node.status()).divergentSince).toMatchObject({ index: 2 });
  });
});
