import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AllowApi } from '../lib/allowFlow.js';
import type { AllowSet, AllowSetEntry } from '../lib/allowSetFlow.js';
import { useAllowSetCard } from './useAllowSetCard.js';

// D-alias-as-entry-row: the ticks of a set card. Ticking an entry that uses an alias ticks and locks the alias; an alias is ticked alone; an alias signed alone declines no entry.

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
const open = () => renderHook(() => useAllowSetCard({ set, machineRef: 'self', saferMode: false, api: {} as AllowApi, onActive: () => undefined }));

describe('useAllowSetCard: alias ticks', () => {
  it('starts with the alias of the default-ticked entry signed and locked', () => {
    const { result } = open();
    expect([...result.current.aliasSel.signed]).toEqual(['flow']);
    expect(result.current.aliasSel.lockedBy.get('flow')).toEqual([1]);
    expect(result.current.signedAliases).toEqual([{ name: 'flow', text: '/bin/flow' }]);
  });

  it('stays locked while ANY ticked entry uses it, free once the last one is unticked', () => {
    const { result } = open();
    act(() => result.current.tick(2, true));
    act(() => result.current.tick(1, false));
    expect(result.current.aliasSel.lockedBy.get('flow')).toEqual([2]);
    act(() => result.current.tick(2, false));
    expect(result.current.aliasSel.signed.size).toBe(0);
    expect(result.current.aliasSel.lockedBy.size).toBe(0);
  });

  it('an alias ticked alone is signed with no entry and declines NO entry (the set keeps waiting: the entries come after the alias)', () => {
    const { result } = open();
    act(() => result.current.tick(1, false));
    act(() => result.current.tickAlias('solo', true));
    expect(result.current.picked).toEqual([]);
    expect(result.current.signedAliases).toEqual([{ name: 'solo', text: '/bin/solo' }]);
    expect(result.current.toDecline).toEqual([]);
  });

  it('with an entry ticked the unticked entries are declined as before, and the explicit alias is signed with it', () => {
    const { result } = open();
    act(() => result.current.tickAlias('solo', true));
    expect(result.current.signedAliases.map((a) => a.name)).toEqual(['flow', 'solo']);
    expect(result.current.toDecline).toEqual([2, 3]);
  });
});
