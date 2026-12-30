import { describe, expect, it } from 'vitest';
import type { DistributePrediction } from '@wadeck-app/machine-core';
import { AwaitTracker, MemoryAwaitStore } from './awaitTracker.js';
import { distributeCommands, type DistributeWatchAnswer } from './distributeCommands.js';
import { DISTRIBUTE_ACCEPTS, DISTRIBUTE_PROTOCOL } from './distributeProtocol.js';
import { DEFAULT_LOG_SETTINGS } from './logSettings.js';
import { makeTestCluster, waitFor, type TestCluster } from './logTestCluster.js';

// W5 of awaited-call.md: the two daemon commands of the SDK, over the REAL log service of a 3-machine cluster (origin m1), called as the daemon registers them.

// a 3-machine cluster with the report wire, and a `cmd` applier that succeeds (the topic of the replicated alias commands)
const cluster = (o: NonNullable<Parameters<typeof makeTestCluster>[1]> = {}): TestCluster => makeTestCluster(3, { ...o, reports: true, extraAppliers: (id) => ({ cmd: { idempotent: true, apply: () => undefined }, ...o.extraAppliers?.(id) }) });

const clean: DistributePrediction = { refused: [], unknown: [] };
const protocol = DISTRIBUTE_PROTOCOL;

function commandsOf(c: TestCluster, precheck: (text: string) => DistributePrediction = () => clean) {
  return distributeCommands({ service: () => c.m('m1').node, awaits: () => c.m('m1').awaits, settings: () => c.settings, precheck });
}

type Watch = Extract<DistributeWatchAnswer, { ok: true }>;
const okWatch = (a: DistributeWatchAnswer): Watch => {
  if (!a.ok) {
    throw new Error(`watch refused: ${a.code}: ${a.message}`);
  }
  return a;
};
const states = (w: Watch): Record<string, string> => Object.fromEntries(w.machines.map((m) => [m.uuid, `${m.state}/${m.code}`]));

/** Watches until final, returning every answer (the SDK loop: ask again with the revision of the last answer). */
async function untilFinal(cmds: ReturnType<typeof commandsOf>, id: string, max = 20): Promise<Watch[]> {
  const seen: Watch[] = [];
  let revision = 0;
  while (seen.length < max) {
    const w = okWatch(await cmds.distributeWatch({ protocol, id, revision }));
    seen.push(w);
    if (w.final) {
      return seen;
    }
    revision = w.revision;
  }
  throw new Error(`not final after ${max} watches: ${JSON.stringify(seen.at(-1))}`);
}

describe('protocol handshake', () => {
  it('names what the daemon implements and accepts', async () => {
    const c = cluster();
    const a = await commandsOf(c).distributeSubmit({ protocol, text: '<@demo> go' });
    expect(a.ok && a.daemon).toEqual({ protocol: DISTRIBUTE_PROTOCOL, accepts: DISTRIBUTE_ACCEPTS });
  });

  it.each([
    [undefined, 'protocol-missing', /add "protocol": "1\.0\.0"/],
    ["one", "protocol-invalid", /send "protocol": "1\.0\.0"/],
    ['0.9.0', 'sdk-too-old', /update @wadeck-app\/machine-distribute-client/],
    ['2.0.0', 'daemon-too-old', /machine cli update/],
  ])('refuses protocol %s with code %s and a fix, nothing submitted', async (given, code, fix) => {
    const c = cluster();
    const cmds = commandsOf(c);
    for (const answer of [await cmds.distributeSubmit({ protocol: given, text: '<@demo> go' }), await cmds.distributeWatch({ protocol: given, id: 'x', revision: 0 })]) {
      expect(answer).toMatchObject({ ok: false, code, fix: expect.stringMatching(fix) });
    }
    expect(c.sent.filter((m) => m.topic === 'log-prepare')).toHaveLength(0);
  });
});

describe('distributeSubmit', () => {
  it('pre-checks like the CLI: a machine that would refuse stops the submit with its cause and fix', async () => {
    const c = cluster();
    const a = await commandsOf(c, () => ({ refused: [{ name: 'm2', cause: 'not in the allow list', fix: 'machine admin allow m2 ...' }], unknown: [] })).distributeSubmit({ protocol, text: '<@demo> go' });
    expect(a).toMatchObject({ ok: false, code: 'not-allowed', message: expect.stringContaining('m2: not in the allow list'), fix: 'machine admin allow m2 ...' });
    expect(c.sent.filter((m) => m.topic === 'log-prepare')).toHaveLength(0);
  });

  it('a message to an actor that a machine would not allow yet is submitted, with the cause and the fix as a warning', async () => {
    const c = cluster();
    const a = await commandsOf(c, () => ({ refused: [{ name: 'm2', cause: 'not in the allow list', fix: 'machine batch-allow m2 ...' }], unknown: [] })).distributeSubmit({ protocol, text: 'task create', actor: 'task' });
    expect(a).toMatchObject({ ok: true, warnings: [expect.stringMatching(/m2: not in the allow list[\s\S]*Fix: machine batch-allow m2/)] });
    expect(JSON.stringify(a)).not.toContain('nothing was submitted');
  });

  it('a machine that sent no allow list is a note in the answer, the command is submitted', async () => {
    const c = cluster();
    const a = await commandsOf(c, () => ({ refused: [], unknown: ['m3'] })).distributeSubmit({ protocol, text: '<@demo> go' });
    expect(a).toMatchObject({ ok: true, notChecked: ['m3'] });
  });

  it('an unreadable allow cache is an error with the file named, not a silent pass', async () => {
    const c = cluster();
    const a = await commandsOf(c, () => {
      throw new Error('allow-cache.json is corrupt');
    }).distributeSubmit({ protocol, text: '<@demo> go' });
    expect(a).toMatchObject({ ok: false, code: 'precheck-failed', message: expect.stringContaining('allow-cache.json is corrupt'), fix: expect.any(String) });
  });

  it('refuses a non-ASCII or empty command, an over-long one, and a body that does not fit, with numbers and the fix', async () => {
    const c = cluster({ settings: { maxCommandBytes: 100 } });
    const cmds = commandsOf(c);
    expect(await cmds.distributeSubmit({ protocol, text: 'caf\u00e9' })).toMatchObject({ ok: false, code: 'invalid-command' });
    expect(await cmds.distributeSubmit({ protocol, text: '' })).toMatchObject({ ok: false, code: 'invalid-command' });
    expect(await cmds.distributeSubmit({ protocol, text: 'x'.repeat(2049) })).toMatchObject({ ok: false, code: 'invalid-command', message: expect.stringContaining('2048') });
    expect(await cmds.distributeSubmit({ protocol, text: '<@demo> go', stdin: 'y'.repeat(200) })).toMatchObject({ ok: false, code: 'command-too-large', message: expect.stringContaining('100'), fix: expect.stringContaining('reference') });
    expect(await cmds.distributeSubmit({ protocol, text: '<@demo> go', stdin: 42 })).toMatchObject({ ok: false, code: 'invalid-request' });
    expect(c.sent.filter((m) => m.topic === 'log-prepare')).toHaveLength(0);
  });

  it('says the log is still starting while there is no service', async () => {
    const cmds = distributeCommands({ service: () => undefined, awaits: () => undefined, settings: () => DEFAULT_LOG_SETTINGS, precheck: () => clean });
    expect(await cmds.distributeSubmit({ protocol, text: 'x' })).toMatchObject({ ok: false, code: 'starting' });
    expect(await cmds.distributeWatch({ protocol, id: 'x', revision: 0 })).toMatchObject({ ok: false, code: 'starting' });
  });
});

describe('distributeWatch over the real log service', () => {
  it('every awake machine is awaited, the origin own outcome is fed locally, and the watch ends final with all applied', async () => {
    const c = cluster();
    const cmds = commandsOf(c);
    const sub = await cmds.distributeSubmit({ protocol, text: '<@demo> go' });
    if (!sub.ok) {
      throw new Error(sub.message);
    }
    const seen = await untilFinal(cmds, sub.id);
    const last = seen.at(-1)!;
    expect(states(last)).toEqual({ m1: 'applied/ok', m2: 'applied/ok', m3: 'applied/ok' });
    expect(last).toMatchObject({ id: sub.id, final: true, complete: true, phase: 'final', index: 1 });
    // revisions only grow, and the origin never sent itself a report
    expect(seen.map((w) => w.revision)).toEqual([...seen.map((w) => w.revision)].sort((a, b) => a - b));
    expect(c.reports.map((r) => `${r.from}>${r.to}`).sort()).toEqual(['m2>m1', 'm3>m1']);
  });

  it('a machine asleep at submission never blocks and is pending-delivered-on-wake; its late outcome shows when it wakes', async () => {
    // m3 is not started yet (asleep since before the submit), it starts at its wake
    const c = cluster({ startAll: false });
    c.sleep('m3');
    c.m('m1').node.start();
    c.m('m2').node.start();
    const cmds = commandsOf(c);
    const sub = await cmds.distributeSubmit({ protocol, text: '<@demo> go' });
    if (!sub.ok) {
      throw new Error(sub.message);
    }
    const seen = await untilFinal(cmds, sub.id);
    const last = seen.at(-1)!;
    expect(states(last)).toEqual({ m1: 'applied/ok', m2: 'applied/ok', m3: 'pending-delivered-on-wake/asleep' });
    expect(last.complete).toBe(true);
    await c.wake('m3');
    await waitFor(() => c.m('m3').stores.applied.read().results[sub.id]?.reported === true, 'm3 applied and reported');
    expect(states(okWatch(await cmds.distributeWatch({ protocol, id: sub.id, revision: last.revision })))).toMatchObject({ m3: 'applied/ok' });
  });

  it('a held request is answered by the change of the state, not before', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const c = cluster({ extraAppliers: (id) => ({ slow: { idempotent: true, apply: async () => (id === 'm2' ? gate : undefined) } }) });
    const cmds = commandsOf(c);
    // the topic `cmd` has no applier in the cluster: submit through the service with the demo topic, then watch
    const { id } = await c.m('m1').node.submit({ topic: 'slow', args: {} }, { awaited: true });
    await waitFor(() => (c.m('m1').awaits.read(id)?.view as { result: { machines: { state: string }[] } } | undefined)?.result.machines.filter((m) => m.state === 'applied').length === 2, 'm1 and m3 applied');
    const open = okWatch(await cmds.distributeWatch({ protocol, id, revision: 0 }));
    expect(open).toMatchObject({ final: false, complete: false, phase: 'applying' });
    let answered = false;
    const pending = cmds.distributeWatch({ protocol, id, revision: open.revision }).then((a) => {
      answered = true;
      return a;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(answered).toBe(false);
    release();
    const done = okWatch(await pending);
    expect(done).toMatchObject({ final: true, complete: true });
    expect(done.revision).toBeGreaterThan(open.revision);
  });

  it('a command that is never decided (maxAttempts exhausted) is reported as failed DATA with the fix, final', async () => {
    const c = cluster({ settings: { maxAttempts: 2 } });
    c.sleep('m2');
    c.sleep('m3');
    const cmds = commandsOf(c);
    const sub = await cmds.distributeSubmit({ protocol, text: '<@demo> go' });
    if (!sub.ok) {
      throw new Error(sub.message);
    }
    const seen = await untilFinal(cmds, sub.id);
    const last = seen.at(-1)!;
    expect(last).toMatchObject({ phase: 'failed', final: true, complete: false, error: { code: 'not-decided-after-attempts', message: expect.stringContaining('not decided after 2 rounds'), fix: expect.stringContaining('log.maxAttempts') } });
  });

  it('an unknown id is refused with the cause and the fix; the number of held requests is bounded', async () => {
    const c = cluster({ settings: { awaitMaxWatchers: 1 } });
    const cmds = commandsOf(c);
    expect(await cmds.distributeWatch({ protocol, id: 'nope', revision: 0 })).toMatchObject({ ok: false, code: 'unknown-await', fix: expect.stringContaining('machine distribute result') });
    expect(await cmds.distributeWatch({ protocol, id: 'x', revision: -1 })).toMatchObject({ ok: false, code: 'invalid-request' });
    c.sleep('m2');
    c.sleep('m3');
    c.settings.maxAttempts = 100;
    const sub = await cmds.distributeSubmit({ protocol, text: '<@demo> go' });
    if (!sub.ok) {
      throw new Error(sub.message);
    }
    const first = cmds.distributeWatch({ protocol, id: sub.id, revision: 99 });
    expect(await cmds.distributeWatch({ protocol, id: sub.id, revision: 99 })).toMatchObject({ ok: false, code: 'too-many-watchers', fix: expect.stringContaining('awaitMaxWatchers') });
    c.m('m1').awaits.close();
    expect(await first).toMatchObject({ ok: true });
  });
});

describe('distributeRelease', () => {
  it('answers the held watch of that watcher only and frees its slot', async () => {
    const c = cluster({ settings: { awaitMaxWatchers: 2 } });
    const cmds = commandsOf(c);
    c.m('m1').awaits.start({ id: 'p', awake: [{ uuid: 'm1', name: 'm1' }, { uuid: 'm2', name: 'm2' }], asleep: [] });
    let otherAnswered = false;
    const mine = cmds.distributeWatch({ protocol, id: 'p', revision: 1, watcher: 'w1' });
    const other = cmds.distributeWatch({ protocol, id: 'p', revision: 1, watcher: 'w2' }).then((a) => {
      otherAnswered = true;
      return a;
    });
    expect(await cmds.distributeRelease({ protocol, watcher: 'w1' })).toEqual({ ok: true });
    expect(okWatch(await mine)).toMatchObject({ revision: 1, final: false });
    expect(otherAnswered).toBe(false);
    // the slot of w1 is free: a third watcher is accepted
    const third = cmds.distributeWatch({ protocol, id: 'p', revision: 1, watcher: 'w3' });
    c.m('m1').awaits.close();
    expect(await third).toMatchObject({ ok: true });
    await other;
  });

  it('refuses a missing watcher and a wrong protocol with the fix', async () => {
    const cmds = commandsOf(cluster());
    expect(await cmds.distributeRelease({ protocol })).toMatchObject({ ok: false, code: 'invalid-request', fix: expect.any(String) });
    expect(await cmds.distributeRelease({ watcher: 'w' })).toMatchObject({ ok: false, code: 'protocol-missing' });
    expect(await cmds.distributeWatch({ protocol, id: 'p', revision: 0, watcher: 7 })).toMatchObject({ ok: false, code: 'invalid-request' });
  });
});

describe('not decided at the ceiling', () => {
  it('is reported as data with the fix text, final', async () => {
    let now = 1_000_000;
    const awaits = new AwaitTracker({ store: new MemoryAwaitStore(), settings: { ...DEFAULT_LOG_SETTINGS, awaitCeilingSeconds: 5 }, now: () => now, self: 'm1', probe: async () => true, audit: () => undefined });
    awaits.start({ id: 'p', awake: [{ uuid: 'm1', name: 'm1' }], asleep: [] });
    const cmds = distributeCommands({ service: () => undefined as never, awaits: () => awaits, settings: () => DEFAULT_LOG_SETTINGS, precheck: () => clean });
    now += 6000;
    await awaits.step();
    const w = okWatch(await cmds.distributeWatch({ protocol, id: 'p', revision: 0 }));
    expect(w).toMatchObject({ phase: 'not-decided', final: true, error: { code: 'not-decided', fix: expect.stringContaining('do not resubmit blindly') } });
  });
});
