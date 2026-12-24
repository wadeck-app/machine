import { describe, expect, it } from 'vitest';
import type { AllowSet, AllowSetEntry } from './allowSetFlow.js';
import { aliasDefineCommand, allTicks, tickState } from './setTickState.js';

// MACH-232: the parent (the set) and its children (entries and proposed aliases) say the same thing: all ticked, none, or a partial state with its reason in plain words.

const entry = (index: number, over: Partial<AllowSetEntry> = {}): AllowSetEntry => ({ index, id: `e${index}`, shell: 'sh', text: `cmd ${index}`, kind: 'exact', hintText: 'no hint', status: 'new', pickable: true, selected: true, ...over });
const set: AllowSet = {
  id: 's1',
  name: 'sbx on mac-m2',
  peer: 'p',
  peerText: 'laptop',
  digest: 'a'.repeat(12),
  secondsLeft: 100,
  machine: { uuid: 'u', name: 'mac-m2' },
  lookNote: '',
  entries: [entry(1, { text: '<@sbx> list' }), entry(2, { status: 'already-allowed' }), entry(3, { status: 'refused', pickable: false }), entry(4, { selected: false, status: 'renew' })],
  proposedAliases: [
    { name: 'sbx', text: 'sbx --json', usedBy: [1], pickable: true },
    { name: 'npm', text: 'npm', usedBy: [], pickable: true },
    { name: 'git', text: 'git', usedBy: [], pickable: false, note: 'defined otherwise' },
  ],
};

describe('allTicks', () => {
  it('every entry that can be signed and every alias that can be signed, nothing else (not the already allowed, not the refused)', () => {
    const t = allTicks(set);
    expect([...t.entries]).toEqual([1, 4]);
    expect([...t.aliases]).toEqual(['sbx', 'npm']);
  });
});

describe('tickState', () => {
  it('all: everything that can be signed is ticked', () => {
    expect(tickState(set, new Set([1, 4]), new Set(['sbx', 'npm']))).toEqual({ state: 'all', ticked: 4, total: 4 });
  });
  it('none: nothing ticked', () => {
    expect(tickState(set, new Set(), new Set())).toEqual({ state: 'none', ticked: 0, total: 4 });
  });
  it('some: a partial state, with how many of how many', () => {
    expect(tickState(set, new Set([1]), new Set(['sbx']))).toEqual({ state: 'some', ticked: 2, total: 4 });
  });
  it('a set with nothing that can be signed is none (never "all of nothing")', () => {
    expect(tickState({ ...set, entries: [entry(3, { pickable: false })], proposedAliases: [] }, new Set(), new Set()).state).toBe('none');
  });
});

describe('aliasDefineCommand: the standalone flow that defines an alias used by no entry', () => {
  it('admin machine: the exact command with the real machine, name and text', () => {
    expect(aliasDefineCommand({ machine: 'mac-m2', name: 'npm', text: 'npm', local: false })).toBe('machine admin cmd-alias set mac-m2 npm "npm"');
  });
  it('a machine that manages its own list: the command that runs on it', () => {
    expect(aliasDefineCommand({ machine: 'mac-m2', name: 'npm', text: 'npm', local: true })).toBe('machine policy cmd-alias set npm "npm"');
  });
  it('a text with a double quote or a dollar sign is quoted so that a terminal reads it as written', () => {
    expect(aliasDefineCommand({ machine: 'm', name: 'e', text: 'echo "$HOME"', local: false })).toBe("machine admin cmd-alias set m e 'echo \"$HOME\"'");
  });
});
