import { describe, expect, it } from 'vitest';
import { hiddenKey, hiddenRequestsKey, hiddenTotal, hideRequests, isHiddenRequest, readHidden, writeHidden, type HiddenStorage } from './hiddenRequests.js';

const memory = (initial: Record<string, string> = {}): HiddenStorage & { data: Record<string, string> } => {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v), removeItem: (k) => void delete data[k] };
};
const UUID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('hidden refused requests (a view filter of the Requests page, never a deletion)', () => {
  it('the key is scoped to the module and to the machine of the page', () => {
    expect(hiddenRequestsKey(UUID)).toBe(`machine:requests:refusedHidden:${UUID}`);
  });

  it('one request is identified by its machine, its caller, its shell and its command', () => {
    const base = { machine: UUID, peer: 'p', shell: 'sh', command: 'ls' };
    expect(hiddenKey({ ...base, machine: OTHER })).not.toBe(hiddenKey(base));
    expect(hiddenKey({ ...base, shell: 'cmd' })).not.toBe(hiddenKey(base));
    expect(hiddenKey({ ...base })).toBe(hiddenKey(base));
  });

  it('reads nothing when nothing is stored', () => {
    expect(readHidden(memory(), UUID)).toEqual({ hidden: {} });
  });

  it('round-trips the hidden requests and removes the entry when none is left', () => {
    const s = memory();
    const map = hideRequests({}, [{ key: 'a', lastSeenAt: 100 }, { key: 'b', lastSeenAt: undefined }]);
    expect(writeHidden(s, UUID, map)).toBeUndefined();
    expect(readHidden(s, UUID)).toEqual({ hidden: { a: 100, b: 0 } });
    expect(writeHidden(s, UUID, {})).toBeUndefined();
    expect(readHidden(s, UUID)).toEqual({ hidden: {} });
    expect(s.data[hiddenRequestsKey(UUID)]).toBeUndefined();
  });

  it('a request asked again AFTER it was hidden is shown again; one seen at or before is still hidden', () => {
    const map = hideRequests({}, [{ key: 'a', lastSeenAt: 100 }]);
    expect(isHiddenRequest(map, 'a', 100)).toBe(true);
    expect(isHiddenRequest(map, 'a', 90)).toBe(true);
    expect(isHiddenRequest(map, 'a', 101)).toBe(false);
    expect(isHiddenRequest(map, 'other', 1)).toBe(false);
  });

  it('a request with no known time stays hidden (never shown again by a guess)', () => {
    const map = hideRequests({}, [{ key: 'a', lastSeenAt: undefined }]);
    expect(isHiddenRequest(map, 'a', undefined)).toBe(true);
  });

  it('hiding again keeps the newest time', () => {
    const map = hideRequests(hideRequests({}, [{ key: 'a', lastSeenAt: 200 }]), [{ key: 'a', lastSeenAt: 100 }]);
    expect(map).toEqual({ a: 200 });
  });

  it('counts the hidden requests among the rows given', () => {
    const map = hideRequests({}, [{ key: 'a', lastSeenAt: 100 }]);
    expect(hiddenTotal(map, [{ key: 'a', lastSeenAt: 50 }, { key: 'a', lastSeenAt: 500 }, { key: 'b', lastSeenAt: 1 }])).toBe(1);
  });

  it('a stored value that is not the expected shape is reported with the consequence and the fix, and ignored', () => {
    const r = readHidden(memory({ [hiddenRequestsKey(UUID)]: '{"a":"yesterday"}' }), UUID);
    expect(r.hidden).toEqual({});
    expect(r.problem).toMatch(/hidden requests.*every refused request is shown.*Deny/);
    const garbage = readHidden(memory({ [hiddenRequestsKey(UUID)]: 'not json' }), UUID);
    expect(garbage.hidden).toEqual({});
    expect(garbage.problem).toMatch(/not valid JSON.*every refused request is shown/);
  });

  it('unreadable storage is reported with the consequence and the fix', () => {
    const broken: HiddenStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => undefined, removeItem: () => undefined };
    expect(readHidden(broken, UUID)).toMatchObject({ hidden: {}, problem: expect.stringMatching(/denied.*not remembered.*allow site data/) });
  });

  it('a write that fails says the choice holds for this page only', () => {
    const broken: HiddenStorage = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => undefined };
    expect(writeHidden(broken, UUID, { a: 1 })).toMatch(/quota.*this page only.*site data/);
  });
});
