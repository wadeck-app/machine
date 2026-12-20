import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AllowSet, AllowSetEntry } from '../lib/allowSetFlow.js';
import { useSetTicks } from './useSetTicks.js';

// D-alias-as-entry-row + D-set-actions-in-bar: the ticks of the sets live in the table (one place), read by the open row, the row actions and the batch bar.
// Ticking an entry that uses an alias ticks and locks the alias; an alias is ticked alone; an alias signed alone declines no entry.

const entry = (index: number, over: Partial<AllowSetEntry> = {}): AllowSetEntry => ({ index, id: `e${index}`, shell: 'sh', text: `cmd ${index}`, kind: 'exact', hintText: '5 calls', times: 5, status: 'new', pickable: true, selected: index === 1, ...over });
const set: AllowSet = {
  id: 's1',
  name: 'flow',
  peer: 'p',
  peerText: 'laptop',
  digest: 'a'.repeat(12),
  secondsLeft: 100,
  machine: { uuid: 'u', name: 'desktop' },
  lookNote: '',
  entries: [entry(1, { text: '<@flow> a', proposed: ['flow'] }), entry(2, { text: '<@flow> b', proposed: ['flow'] }), entry(3)],
  proposedAliases: [
    { name: 'flow', text: '/bin/flow', usedBy: [1, 2], pickable: true },
    { name: 'solo', text: '/bin/solo', usedBy: [], pickable: true },
  ],
};
const item = { set, machineRef: 'self', canAllow: true, allowNote: '', fetchedAtMs: 0 };
const open = () => renderHook(() => useSetTicks());
const sel = (r: ReturnType<typeof open>) => r.result.current.selectionOf(item);

describe('useSetTicks', () => {
  it('starts with the entries the page proposes ticked, and the alias of the ticked entry signed and locked', () => {
    const r = open();
    expect([...sel(r).ticked]).toEqual([1]);
    expect([...sel(r).aliasSel.signed]).toEqual(['flow']);
    expect(sel(r).aliasSel.lockedBy.get('flow')).toEqual([1]);
    expect(sel(r).signedAliases).toEqual([{ name: 'flow', text: '/bin/flow' }]);
    expect(r.result.current.hasSelection(item)).toBe(true);
  });

  it('stays locked while ANY ticked entry uses it, free once the last one is unticked', () => {
    const r = open();
    act(() => r.result.current.tick(set, 2, true));
    act(() => r.result.current.tick(set, 1, false));
    expect(sel(r).aliasSel.lockedBy.get('flow')).toEqual([2]);
    act(() => r.result.current.tick(set, 2, false));
    expect(sel(r).aliasSel.signed.size).toBe(0);
    expect(sel(r).aliasSel.lockedBy.size).toBe(0);
    expect(r.result.current.hasSelection(item)).toBe(false);
  });

  it('an alias ticked alone is signed with no entry and declines NO entry (the set keeps waiting: the entries come after the alias)', () => {
    const r = open();
    act(() => r.result.current.tick(set, 1, false));
    act(() => r.result.current.tickAlias(set, 'solo', true));
    expect(sel(r).picked).toEqual([]);
    expect(sel(r).signedAliases).toEqual([{ name: 'solo', text: '/bin/solo' }]);
    expect(sel(r).toDecline).toEqual([]);
    expect(r.result.current.hasSelection(item)).toBe(true);
  });

  it('with an entry ticked the unticked entries are declined, and the explicit alias is signed with it', () => {
    const r = open();
    act(() => r.result.current.tickAlias(set, 'solo', true));
    expect(sel(r).signedAliases.map((a) => a.name)).toEqual(['flow', 'solo']);
    expect(sel(r).toDecline).toEqual([2, 3]);
  });

  it('ticks of one set never touch another set', () => {
    const r = open();
    act(() => r.result.current.tick({ ...set, id: 'other' }, 3, true));
    expect([...sel(r).ticked]).toEqual([1]);
  });
});
