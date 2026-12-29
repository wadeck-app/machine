import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AllowSetEntry } from '../lib/allowSetFlow.js';
import { buildRows, type RowsInput } from '../lib/requestsTableRows.js';
import { AllowSetEntries } from './AllowSetEntries.js';
import { CommandCell } from './CommandCell.js';

// The Requests table lists what needs a decision: an entry that is already allowed is NOT listed in the expanded set, one line says how many were left out; the entry numbers stay
// the original ones (the alias lines and the CLI name them).

const entry = (index: number, over: Partial<AllowSetEntry> = {}): AllowSetEntry => ({ index, id: `e${index}`, shell: 'sh', text: `cmd ${index}`, kind: 'exact', hintText: '5 calls', status: 'new', pickable: true, selected: true, ...over });
const allowed = (index: number): AllowSetEntry => entry(index, { status: 'already-allowed', pickable: false, selected: false });

describe('AllowSetEntries: already allowed entries', () => {
  it('lists only the entries left, with their ORIGINAL numbers, and ONE line for the others', () => {
    render(<AllowSetEntries entries={[entry(1), entry(2), entry(3), allowed(4), allowed(5), entry(6)]} ticked={new Set([1])} canAllow onToggle={() => undefined} />);
    expect(screen.getAllByTestId('set-entry').map((e) => e.getAttribute('aria-label'))).toEqual(['Entry 1', 'Entry 2', 'Entry 3', 'Entry 6']);
    expect(screen.queryByText('Already allowed')).toBeNull();
    expect(screen.getByTestId('set-entries-hidden')).toHaveTextContent('2 of 6 entries already allowed, not listed');
  });
  it('says nothing when no entry is already allowed', () => {
    render(<AllowSetEntries entries={[entry(1), entry(2)]} ticked={new Set()} canAllow onToggle={() => undefined} />);
    expect(screen.queryByTestId('set-entries-hidden')).toBeNull();
  });
  it('one entry: singular', () => {
    render(<AllowSetEntries entries={[entry(1), allowed(2)]} ticked={new Set()} canAllow onToggle={() => undefined} />);
    expect(screen.getByTestId('set-entries-hidden')).toHaveTextContent('1 of 2 entries already allowed, not listed');
  });
});

describe('AllowSetEntries: a message to an actor', () => {
  it('can be ticked and says, before the signature, which actor receives it and how it is started', () => {
    const line = 'message to actor "task" (not run in a shell), starts ["/usr/bin/task"]';
    render(<AllowSetEntries entries={[entry(1, { actor: 'task', actorLine: line })]} ticked={new Set([1])} canAllow onToggle={() => undefined} />);
    expect(screen.getByText(line)).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Select entry 1' })).toBeEnabled();
  });
});

describe('CommandCell of a set', () => {
  it('reads "4 of 6 left" when some entries are already allowed', () => {
    render(<CommandCell text="Batch" set={{ count: 4, total: 6, stdinCount: 0 }} />);
    expect(screen.getByTestId('command-cell')).toHaveTextContent('Batch4 of 6 left');
  });
  it('keeps "6 commands" when none is', () => {
    render(<CommandCell text="Batch" set={{ count: 6, stdinCount: 0 }} />);
    expect(screen.getByTestId('command-cell')).toHaveTextContent('Batch6 commands');
  });
});

describe('buildRows: a set with nothing left to allow', () => {
  const item = (entries: AllowSetEntry[]) => ({ set: { id: 's1', name: 'Batch', peerText: 'alice', secondsLeft: 100, machine: { uuid: 'u', name: 'laptop' }, entries }, machineRef: 'self', canAllow: true, fetchedAtMs: 0 });
  const input = (sets: unknown[], over: Partial<RowsInput> = {}): RowsInput => ({ held: [], refused: [], sets, allow: undefined, records: {}, hidden: {}, allowedRefused: new Set(), undelivered: {}, setsAnswered: new Set(), setsActive: {}, fetchedAt: 0, elapsedSince: () => 0, ...over }) as unknown as RowsInput;
  it('is not a row when every entry is already allowed', () => {
    expect(buildRows(input([item([allowed(1), allowed(2)])]))).toEqual([]);
  });
  it('stays a row when every entry is allowed but a proposed alias is left to sign (an alias is allowable alone)', () => {
    const withAlias = { ...item([allowed(1)]), set: { ...item([allowed(1)]).set, proposedAliases: [{ name: 'flow', text: '/bin/flow', usedBy: [1], pickable: true }] } };
    expect(buildRows(input([withAlias]))).toHaveLength(1);
    const refused = { ...item([allowed(1)]), set: { ...item([allowed(1)]).set, proposedAliases: [{ name: 'flow', text: '/bin/flow', usedBy: [1], pickable: false }] } };
    expect(buildRows(input([refused]))).toEqual([]);
  });
  it('stays a row when one entry is left; its count is the entries left', () => {
    const [row] = buildRows(input([item([allowed(1), entry(2)])]));
    expect(row).toMatchObject({ commandCount: 1, commandTotal: 2 });
  });
  it('stays while its Allow runs (an active set is never dropped under the owner)', () => {
    const it1 = item([allowed(1)]);
    expect(buildRows(input([], { setsActive: { s1: it1 } as never }))).toHaveLength(1);
  });
});
