import { describe, expect, it } from 'vitest';
import { readStateFilter, STATE_FILTER_KEY, writeStateFilter } from './stateFilterPref.js';
import type { StyleStorage } from './allowStyle.js';

const memory = (initial: Record<string, string> = {}): StyleStorage & { data: Record<string, string> } => {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
};
const broken: StyleStorage = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('quota');
  },
};

describe('state filter preference (chips All / Waiting now / Refused) of the Requests page', () => {
  it('the key is scoped to the Requests page', () => {
    expect(STATE_FILTER_KEY).toBe('machine:requests:stateFilter');
  });

  it('nothing stored: the default given by the page, no problem', () => {
    expect(readStateFilter(memory(), 'waiting')).toEqual({ state: 'waiting' });
  });

  it('restores each stored value', () => {
    for (const v of ['all', 'waiting', 'refused'] as const) {
      expect(readStateFilter(memory({ [STATE_FILTER_KEY]: v }), 'all')).toEqual({ state: v });
    }
  });

  it('writes then reads back', () => {
    const s = memory();
    expect(writeStateFilter(s, 'refused')).toBeUndefined();
    expect(s.data[STATE_FILTER_KEY]).toBe('refused');
    expect(readStateFilter(s, 'waiting')).toEqual({ state: 'refused' });
  });

  it('a corrupt value falls back to the default and is reported', () => {
    const r = readStateFilter(memory({ [STATE_FILTER_KEY]: '{"x":1}' }), 'waiting');
    expect(r.state).toBe('waiting');
    expect(r.problem).toMatch(/not one of All, Waiting now, Refused/);
  });

  it('an unreadable or unwritable storage is reported, never thrown', () => {
    const r = readStateFilter(broken, 'waiting');
    expect(r.state).toBe('waiting');
    expect(r.problem).toMatch(/blocked/);
    expect(writeStateFilter(broken, 'all')).toMatch(/quota/);
  });
});
