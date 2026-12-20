import { describe, expect, it } from 'vitest';
import { HOLD_MS, MIN_READING_MS, SLOW_MS, deriveNetwork, holdStates, networkSummary, seenText, sortNetwork, type NetworkInput, type NetworkMachine } from './networkState.js';

const peer = (name: string) => ({ uuid: `u-${name}`, name });
const input = (over: Partial<NetworkInput> = {}): NetworkInput => ({
  peers: [peer('a')],
  reachability: {},
  outcomes: null,
  loadedAt: null,
  answered: [],
  pulling: false,
  readingMs: 0,
  held: {},
  ...over,
});
const only = (over: Partial<NetworkInput>): NetworkMachine => deriveNetwork(input(over))[0] as NetworkMachine;
const machine = (name: string, kind: NetworkMachine['kind'], extra: Partial<NetworkMachine> = {}): NetworkMachine => ({ uuid: `u-${name}`, name, kind, label: kind, detail: '', count: 0, ...extra });

describe('deriveNetwork: the state of each other machine, only from what the page knows', () => {
  it('a machine the probe cannot reach directly is Offline, with its last seen time, even while the pull is slow', () => {
    const m = only({ reachability: { 'u-a': { state: 'not-direct', text: 'not reachable directly (last seen 2 h ago; relay inbox only)', seenAt: 1000 } }, pulling: true, readingMs: SLOW_MS + 1 });
    expect(m).toMatchObject({ kind: 'offline', label: 'Offline', seenAt: 1000, detail: 'not reachable directly (last seen 2 h ago; relay inbox only)' });
  });

  it('a failed read of a machine that is not known offline is Unreachable with the message as its detail', () => {
    const m = only({ outcomes: [{ peer: peer('a'), ok: false, message: 'cannot reach a: no answer' }], loadedAt: 5000, reachability: { 'u-a': { state: 'direct', text: 'direct now' } } });
    expect(m).toMatchObject({ kind: 'unreachable', label: 'Unreachable', detail: 'cannot reach a: no answer' });
    expect(m.seenAt).toBeUndefined();
  });

  it('an answered read is Online, seen when the page loaded it (seconds)', () => {
    expect(only({ outcomes: [{ peer: peer('a'), ok: true }], loadedAt: 5_000_000 })).toMatchObject({ kind: 'online', label: 'Online', seenAt: 5000 });
  });

  it('a direct probe alone is Online, seen at the check', () => {
    expect(only({ reachability: { 'u-a': { state: 'direct', text: 'direct now', seenAt: 42 } } })).toMatchObject({ kind: 'online', seenAt: 42 });
  });

  it('nothing known is "Not read yet", never invented', () => {
    expect(only({})).toMatchObject({ kind: 'unknown', label: 'Not read yet' });
  });

  it('a read under the minimum is not told: the machine keeps its last state', () => {
    const outcomes = [{ peer: peer('a'), ok: true }];
    expect(only({ outcomes, loadedAt: 1000, pulling: true, readingMs: MIN_READING_MS - 1 }).kind).toBe('online');
    expect(only({ pulling: true, readingMs: MIN_READING_MS - 1 }).kind).toBe('unknown');
  });

  it('a read of at least the minimum is Reading, then Slow after the slow limit, until the machine answers', () => {
    expect(only({ pulling: true, readingMs: MIN_READING_MS }).kind).toBe('reading');
    expect(only({ pulling: true, readingMs: SLOW_MS }).kind).toBe('slow');
    expect(only({ pulling: true, readingMs: SLOW_MS, answered: ['u-a'], outcomes: [{ peer: peer('a'), ok: true }], loadedAt: 1000 }).kind).toBe('online');
  });

  it('loading: a machine being read shows it at once when the person asked, after the minimum read for the timer, until it answers; never offline or skipped', () => {
    expect(only({ pulling: true, asked: true, readingMs: 0 }).loading).toBe(true);
    expect(only({ pulling: true, readingMs: MIN_READING_MS - 1 }).loading).toBe(false);
    expect(only({ pulling: true, readingMs: MIN_READING_MS }).loading).toBe(true);
    expect(only({ pulling: true, readingMs: SLOW_MS + 1 }).loading).toBe(true);
    expect(only({ pulling: true, asked: true, answered: ['u-a'] }).loading).toBe(false);
    expect(only({ pulling: true, asked: true, skipped: ['u-a'] }).loading).toBe(false);
    expect(only({ pulling: false, asked: true }).loading).toBe(false);
    expect(only({ pulling: true, asked: true, reachability: { 'u-a': { state: 'not-direct', text: 'off' } } }).loading).toBe(false);
  });

  it('carries the number of requests held for the machine', () => {
    expect(only({ held: { 'u-a': 3 } }).count).toBe(3);
  });

  it('answered while pulling: the machine that answered is not read again', () => {
    expect(only({ pulling: true, readingMs: 2000, answered: ['u-a'] }).kind).toBe('unknown');
  });
});

describe('holdStates: a state is held before it is replaced', () => {
  it('shows the first state at once', () => {
    const r = holdStates({}, [machine('a', 'reading')], 1000, HOLD_MS);
    expect(r.shown[0]?.kind).toBe('reading');
    expect(r.recheckAt).toBeNull();
  });

  it('keeps the shown state while it is younger than the hold, and says when to look again', () => {
    const first = holdStates({}, [machine('a', 'reading')], 1000, HOLD_MS);
    const r = holdStates(first.held, [machine('a', 'online')], 1000 + HOLD_MS - 1, HOLD_MS);
    expect(r.shown[0]?.kind).toBe('reading');
    expect(r.recheckAt).toBe(1000 + HOLD_MS);
  });

  it('replaces it once held long enough', () => {
    const first = holdStates({}, [machine('a', 'reading')], 1000, HOLD_MS);
    const r = holdStates(first.held, [machine('a', 'online')], 1000 + HOLD_MS, HOLD_MS);
    expect(r.shown[0]?.kind).toBe('online');
    expect(r.recheckAt).toBeNull();
  });

  it('the same state keeps its start (a refresh of its seen time does not restart the hold)', () => {
    const first = holdStates({}, [machine('a', 'online', { seenAt: 1 })], 1000, HOLD_MS);
    const r = holdStates(first.held, [machine('a', 'online', { seenAt: 2 })], 2000, HOLD_MS);
    expect(r.held['u-a']?.since).toBe(1000);
    expect(r.shown[0]?.seenAt).toBe(2);
  });

  it('a held state still shows the current request count, and a machine that left is forgotten', () => {
    const first = holdStates({}, [machine('a', 'reading'), machine('b', 'online')], 1000, HOLD_MS);
    const r = holdStates(first.held, [machine('a', 'online', { count: 4 })], 1500, HOLD_MS);
    expect(r.shown).toHaveLength(1);
    expect(r.shown[0]).toMatchObject({ kind: 'reading', count: 4 });
    expect(Object.keys(r.held)).toEqual(['u-a']);
  });
});

describe('sortNetwork', () => {
  const list = [machine('z', 'online'), machine('b', 'offline'), machine('a', 'online'), machine('c', 'unreachable')];
  it('by state puts the problems first, then by name', () => {
    expect(sortNetwork(list, 'state').map((m) => m.name)).toEqual(['c', 'b', 'a', 'z']);
  });
  it('by name', () => {
    expect(sortNetwork(list, 'name').map((m) => m.name)).toEqual(['a', 'b', 'c', 'z']);
  });
  it('does not change its input', () => {
    sortNetwork(list, 'name');
    expect(list.map((m) => m.name)).toEqual(['z', 'b', 'a', 'c']);
  });
});

describe('networkSummary: the problems only, grouped by cause', () => {
  it('all online: one sentence', () => {
    expect(networkSummary([machine('a', 'online'), machine('b', 'online')])).toMatchObject({ allOk: true, line: 'All 2 machines answered', groups: [] });
    expect(networkSummary([machine('a', 'online')]).line).toBe('The machine answered');
  });

  it('groups by cause in a fixed order, the online ones are not listed', () => {
    const s = networkSummary([machine('a', 'online'), machine('b', 'offline'), machine('c', 'unreachable'), machine('d', 'offline'), machine('e', 'slow')]);
    expect(s.allOk).toBe(false);
    expect(s.groups.map((g) => [g.kind, g.title, g.machines.map((m) => m.name)])).toEqual([
      ['unreachable', 'Not answering', ['c']],
      ['slow', 'Answering slowly', ['e']],
      ['offline', 'Offline', ['b', 'd']],
    ]);
    expect(s.line).toBe('1 of 5 machines answered');
  });

  it('no machine: no line, nothing is ok', () => {
    expect(networkSummary([])).toMatchObject({ allOk: false, line: '', groups: [] });
  });
});

describe('seenText', () => {
  const now = 1_000_000_000;
  it('says nothing when it does not know', () => {
    expect(seenText(undefined, now)).toBe('');
  });
  it('writes a short age', () => {
    expect(seenText(now / 1000 - 5, now)).toBe('just now');
    expect(seenText(now / 1000 - 90, now)).toBe('90 s ago');
    expect(seenText(now / 1000 - 600, now)).toBe('10 min ago');
    expect(seenText(now / 1000 - 5 * 3600, now)).toBe('5 h ago');
    expect(seenText(now / 1000 - 3 * 86_400, now)).toBe('3 d ago');
  });
});

describe('deriveNetwork: the label of a failed read follows its cause (peerFailureWording)', () => {
  const failed = (message: string) => only({ outcomes: [{ peer: peer('a'), ok: false, message }], loadedAt: 5000 });
  it('says what is wrong, not "unreachable" for a machine that answered with a refusal', () => {
    expect(failed('cannot reach a: cannot connect to "a"').label).toBe('Unreachable');
    expect(failed('the peer is too old to list its requests: update it').label).toBe('Needs update');
    expect(failed('a does not list you as a recipient of its request notices').label).toBe('Needs admin key');
    expect(failed('something else broke').label).toBe('Read failed');
  });
  it('all of them stay in the Not answering group', () => {
    expect(failed('the peer is too old to list its requests').kind).toBe('unreachable');
  });
});
