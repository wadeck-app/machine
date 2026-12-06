import { describe, expect, it } from 'vitest';
import { clearedKey, hiddenCount, readCleared, visibleRows, writeCleared, type ClearedStorage } from './clearedHistory.js';

const memory = (initial: Record<string, string> = {}): ClearedStorage & { data: Record<string, string> } => {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v), removeItem: (k) => void delete data[k] };
};
const UUID = '11111111-1111-4111-8111-111111111111';
const rows = [{ at: 300 }, { at: 200 }, { at: 100 }];

describe('cleared-before marker of the history (a view filter, never a deletion)', () => {
  it('the key is scoped to the module and to the machine', () => {
    expect(clearedKey(UUID)).toBe(`machine:requests:historyClearedBefore:${UUID}`);
  });

  it('reads nothing when nothing is stored', () => {
    expect(readCleared(memory(), UUID)).toEqual({ before: null });
  });

  it('round-trips the marker and removes it on restore', () => {
    const s = memory();
    expect(writeCleared(s, UUID, 200)).toBeUndefined();
    expect(readCleared(s, UUID)).toEqual({ before: 200 });
    expect(writeCleared(s, UUID, null)).toBeUndefined();
    expect(readCleared(s, UUID)).toEqual({ before: null });
  });

  it('a stored value that is not a positive integer is reported and ignored', () => {
    const r = readCleared(memory({ [clearedKey(UUID)]: 'yesterday' }), UUID);
    expect(r.before).toBeNull();
    expect(r.problem).toMatch(/"yesterday".*Clear history/);
  });

  it('unreadable storage is reported with the consequence and the fix', () => {
    const broken: ClearedStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => undefined, removeItem: () => undefined };
    expect(readCleared(broken, UUID)).toMatchObject({ before: null, problem: expect.stringMatching(/denied.*not remembered.*allow site data/) });
  });

  it('a write that fails says the history stays cleared for this page only', () => {
    const broken: ClearedStorage = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => undefined };
    expect(writeCleared(broken, UUID, 5)).toMatch(/quota.*this page only.*site data/);
  });

  it('hides the rows at or before the marker, counts them, keeps the rest', () => {
    expect(visibleRows(rows, 200)).toEqual([{ at: 300 }]);
    expect(hiddenCount(rows, 200)).toBe(2);
    expect(visibleRows(rows, null)).toEqual(rows);
    expect(hiddenCount(rows, null)).toBe(0);
  });
});
