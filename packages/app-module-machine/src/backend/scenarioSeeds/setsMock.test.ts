import { describe, expect, it } from 'vitest';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { REQUESTS_SETS_SEED_NAMES, requestsSetsSeed } from '../../commons/machinesRequestsSetsSeed.js';
import { setRows } from '../allowSets.js';
import { NOW, policyOf, setView } from '../setSeed.testUtil.js';

// The scenarios of the sets of commands answer what the real routes answer: the rows of a set have the keys, the statuses and the wording of the backend `setRows`
// (allowSets.ts), so the page the scenario shows is the page the real backend feeds.

const P = '/api/modules/machine';
const MIDGARD2 = '11111111-1111-4111-8111-111111111111';
const THINK = '22222222-2222-4222-8222-222222222222';
const START = 1_800_000_000_000;

function call(routes: ReturnType<typeof requestsRoutes>, route: string, input: { params?: Record<string, string>; body?: unknown } = {}) {
  const handler = routes[route.replace(' ', ` ${P}`)];
  if (handler === undefined) {
    throw new Error(`no route ${route}`);
  }
  return handler({ params: input.params ?? {}, body: input.body }) as { status?: number; body: any };
}
const routesOf = (name: (typeof REQUESTS_SETS_SEED_NAMES)[number], now = { ms: START }) => ({ now, routes: requestsRoutes(requestsSetsSeed(name, START), () => now.ms) });

describe('requests-set-waiting', () => {
  it('GET /requests carries one set of 5 entries, every box ticked, the permanent hint flagged, the count of the tab includes it', () => {
    const { body } = call(routesOf('requests-set-waiting').routes, 'GET /requests');
    expect(body.sets).toHaveLength(1);
    const set = body.sets[0];
    expect(set).toMatchObject({ name: 'task remote', tool: 'task 2026.12.1', peerText: 'thinkcentre', machine: { name: 'midgard2' }, lookNote: '' });
    expect(set.entries.map((e: { selected: boolean }) => e.selected)).toEqual([true, true, true, true, true]);
    expect(set.entries[4]).toMatchObject({ hintText: 'permanent', flag: 'permanent (no limit)' });
    expect(set.entries[3].stdin).toMatchObject({ format: 'json' });
    // 3 held + 1 refused group of the base state + the set.
    expect(body.count).toBe(5);
    expect(body.setsError).toBe('');
  });

  it('its rows are the rows of the real backend for the same manifest (keys, hints, kinds, stdin, notes)', () => {
    const { body } = call(routesOf('requests-set-waiting').routes, 'GET /requests');
    const mock = body.sets[0];
    const real = setRows(
      [
        setView([
          { id: 'task-list', shell: 'sh', text: 'task list --json', for: '30d', why: 'list the tasks of the day' },
          { id: 'task-show', shell: 'sh', text: 'task show <taskId:hexid(8)> --json', for: '30d', why: 'read one task' },
          { id: 'task-done', shell: 'sh', text: 'task done <taskId:hexid(8)>', times: 10 },
          { id: 'queue-push', shell: 'sh', text: 'queue push remote.probe --stdin', times: 5, stdin: { format: 'json', chars: ['letters', 'digits', 'space', 'json'], max: '64k' }, why: 'hand a probe to the queue' },
          { id: 'flow-status', shell: 'sh', text: 'flow status', for: 'permanent' },
        ], { why: 'start of the agent session' }),
      ],
      undefined,
      { uuid: MIDGARD2, name: 'midgard2' },
      NOW,
    )[0];
    expect(mock.entries).toEqual(real?.entries);
    expect(Object.keys(mock).sort()).toEqual(Object.keys(real as object).filter((k) => k !== 'statusNote').sort());
  });
});

describe('requests-set-partly-renew', () => {
  it('thinkcentre reports a set with one entry per status; the unlock is needed to see it', () => {
    const { routes } = routesOf('requests-set-partly-renew');
    expect(call(routes, 'GET /requests').body.sets).toEqual([]);
    const { body } = call(routes, 'POST /requests/remote', { body: { machine: THINK } });
    expect(body.sets).toHaveLength(1);
    const set = body.sets[0];
    expect(set.machine).toEqual({ uuid: THINK, name: 'thinkcentre' });
    expect(set.entries.map((e: { status: string }) => e.status)).toEqual(['new', 'renew', 'different', 'already-allowed', 'declined', 'refused']);
    expect(set.entries.map((e: { selected: boolean }) => e.selected)).toEqual([true, false, false, false, false, false]);
    expect(set.entries.map((e: { pickable: boolean }) => e.pickable)).toEqual([true, true, true, false, false, false]);
    expect(set.lookNote).toContain('entry 2 (renew needed)');
    expect(set.lookNote).toContain('entry 3 (different shell)');
  });

  it('computes the same statuses, notes and starting selection as the real backend for the same manifest and policy', () => {
    const { body } = call(routesOf('requests-set-partly-renew').routes, 'POST /requests/remote', { body: { machine: THINK } });
    const mock = body.sets[0];
    const view = setView(
      [
        { id: 'flow-status', shell: 'sh', text: 'flow status', times: 20 },
        { id: 'flow-list', shell: 'sh', text: 'flow list --json', for: '7d', why: 'it was allowed for 7 days and expired' },
        { id: 'flow-logs', shell: 'sh', text: 'flow logs --last', for: '1d' },
        { id: 'flow-history', shell: 'sh', text: 'flow history', times: 5 },
        { id: 'flow-stop', shell: 'sh', text: 'flow stop <flowId:name>', times: 1 },
      ],
      { declined: [5] },
    );
    const policy = policyOf([
      { shell: 'sh', command: 'flow list --json', limits: { expiresAt: NOW - 10 } },
      { shell: 'bash', command: 'flow logs --last' },
      { shell: 'sh', command: 'flow history', limits: { maxCalls: 5 } },
    ]);
    const real = setRows([view], policy, { uuid: THINK, name: 'thinkcentre' }, NOW)[0];
    for (let i = 0; i < 5; i += 1) {
      const m = mock.entries[i];
      const r = real?.entries[i];
      expect({ status: m.status, pickable: m.pickable, selected: m.selected, note: m.note, hintText: m.hintText }, `entry ${i + 1}`).toEqual({ status: r?.status, pickable: r?.pickable, selected: r?.selected, note: r?.note, hintText: r?.hintText });
    }
    expect(mock.lookNote).toBe(real?.lookNote);
  });

  it('thinkcentre has no set that expires before the scenario: the countdown follows the clock', () => {
    const { routes, now } = routesOf('requests-set-partly-renew');
    const first = call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body.sets[0].secondsLeft;
    now.ms += 100_000;
    expect(call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body.sets[0].secondsLeft).toBe(first - 100);
  });
});

describe('requests-set-expiring', () => {
  it('one set ends within the minute (the page counts it down to expired: its box is disabled with the reason), nothing else is listed', () => {
    const { body } = call(routesOf('requests-set-expiring').routes, 'GET /requests');
    expect(body.sets).toHaveLength(1);
    expect(body.sets[0].secondsLeft).toBeGreaterThan(0);
    expect(body.sets[0].secondsLeft).toBeLessThanOrEqual(30);
    expect(body.waiting).toEqual([]);
    expect(body.pending).toEqual([]);
  });
});

describe('requests-set-resolved', () => {
  it('a Deny ends the set, a mark of declined entries keeps it, an Allow that signs every entry left makes it leave the list', () => {
    const { routes } = routesOf('requests-set-resolved');
    const ids = call(routes, 'GET /requests').body.sets.map((s: { id: string }) => s.id);
    expect(ids).toEqual(['5e7a0001', '5e7a0003']);
    expect(call(routes, 'POST /allow-sets/resolve', { body: { id: '5e7a0003', deny: true, reason: 'not this tool' } }).body).toMatchObject({ ok: true, state: 'denied', name: 'queue remote' });
    expect(call(routes, 'GET /requests').body.sets.map((s: { id: string }) => s.id)).toEqual(['5e7a0001']);
    expect(call(routes, 'POST /allow-sets/resolve', { body: { id: '5e7a0001', declined: [3] } }).body).toMatchObject({ ok: true, declined: [3] });
    const after = call(routes, 'GET /requests').body.sets[0];
    expect(after.entries[2].status).toBe('declined');
    // The policy of the Allow (entries 1 and 2) is posted: nothing is left to decide, the set is over.
    call(routes, 'POST /allow', { body: { policy: { body: { target: MIDGARD2, defaults: [{ shell: 'sh', command: 'task list --json' }, { shell: 'sh', template: 'task show <taskId:hexid(8)> --json' }] } } } });
    expect(call(routes, 'GET /requests').body.sets).toEqual([]);
  });

  it('an unknown set and a call without deny or declined are refused with a sentence that names the fix', () => {
    const { routes } = routesOf('requests-set-resolved');
    expect(call(routes, 'POST /allow-sets/resolve', { body: { id: 'ffffffff', deny: true } })).toMatchObject({ status: 404, body: { kind: 'unknown-set' } });
    expect(call(routes, 'POST /allow-sets/resolve', { body: { id: '5e7a0001' } }).status).toBe(400);
  });
});

describe('requests-set-error', () => {
  it('the mark and the Deny are refused with the sentence of the machine; thinkcentre reports that it cannot read its sets', () => {
    const { routes } = routesOf('requests-set-error');
    const refused = call(routes, 'POST /allow-sets/resolve', { body: { id: '5e7a0001', declined: [3] } });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ kind: 'set-closed' });
    expect(refused.body.message).toMatch(/already ended: withdrawn/);
    expect(call(routes, 'POST /allow-sets/resolve', { body: { id: '5e7a0001', deny: true } }).status).toBe(409);
    const peer = call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body;
    expect(peer.sets).toEqual([]);
    expect(peer.setsError).toMatch(/allow-sets.json is damaged/);
  });
});

describe('requests-sets-unreadable', () => {
  it('no set, and a setsError that says what to run, in the same words as the backend', () => {
    const { body } = call(routesOf('requests-sets-unreadable').routes, 'GET /requests');
    expect(body.sets).toEqual([]);
    expect(body.setsError).toMatch(/machine cli update/);
    expect(body.setsError).toMatch(/older than this page/);
  });
});

describe('requests-set-proposed-aliases (MACH-232)', () => {
  it('a set whose manifest defines 4 aliases, one used by an entry and three used by none: the entries name the alias they use and each alias lists its entries', () => {
    const { body } = call(routesOf('requests-set-proposed-aliases').routes, 'GET /requests');
    const set = body.sets[0];
    expect(set.name).toBe('sbx on mac-m2');
    expect(set.proposedAliases.map((a: { name: string }) => a.name)).toEqual(['git', 'node', 'npm', 'sbx']);
    expect(set.proposedAliases.find((a: { name: string }) => a.name === 'sbx')).toMatchObject({ usedBy: [1], pickable: true });
    for (const n of ['git', 'node', 'npm']) expect(set.proposedAliases.find((a: { name: string }) => a.name === n)).toMatchObject({ usedBy: [], pickable: true });
    expect(set.entries[0]).toMatchObject({ text: '<@sbx> list --json', proposed: ['sbx'] });
    expect(set.entries[1].proposed).toBeUndefined();
  });
});

describe('requests-set-flow-13 (MACH-255)', () => {
  it('one set of 13 commands in one shell, nine of them typed', () => {
    const { body } = call(routesOf('requests-set-flow-13').routes, 'GET /requests');
    expect(body.sets).toHaveLength(1);
    expect(body.sets[0].entries).toHaveLength(13);
    expect(new Set(body.sets[0].entries.map((e: { shell: string }) => e.shell))).toEqual(new Set(['sh']));
    expect(body.sets[0].entries.filter((e: { kind: string }) => e.kind === 'typed')).toHaveLength(10);
  });
});
