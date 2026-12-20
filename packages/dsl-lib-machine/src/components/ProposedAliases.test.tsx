import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { aliasTicks, type AllowSetEntry, type PreparedSet, type ProposedAlias } from '../lib/allowSetFlow.js';
import { AllowSetEntries } from './AllowSetEntries.js';
import { AllowSetReady } from './AllowSetReady.js';

// #388 + D-alias-as-entry-row: the definitions a set PROPOSES are rows of the SAME list as the command entries (same component, checkbox, badge, text, secondary line), in FULL.
// A proposal grants nothing: the text is a caller's, shown as text nodes only; only the signed policy defines an alias.

const FLOW = '/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow';
const entry = (index: number, over: Partial<AllowSetEntry> = {}): AllowSetEntry => ({ index, id: `e${index}`, shell: 'sh', text: `cmd ${index}`, kind: 'exact', hintText: '5 calls', status: 'new', pickable: true, selected: true, ...over });
const entries = [entry(1, { text: '<@flow> status', proposed: ['flow'] }), entry(2, { text: '<@flow> show', proposed: ['flow'] }), entry(3, { text: '<@sbx> list', proposed: ['sbx'] }), entry(4)];
const aliases: ProposedAlias[] = [
  { name: 'flow', text: FLOW, usedBy: [1, 2], pickable: true },
  { name: 'sbx', text: '/usr/bin/sbx', usedBy: [3], pickable: true },
  { name: 'solo', text: '/bin/solo', usedBy: [], pickable: true },
];

function Harness({ initial = [1], explicit = [] as string[], canAllow = true, onToggleAlias = () => undefined }: { initial?: number[]; explicit?: string[]; canAllow?: boolean; onToggleAlias?: (n: string, on: boolean) => void }) {
  const ticked = new Set(initial);
  return <AllowSetEntries entries={entries} ticked={ticked} aliases={aliases} aliasTicks={aliasTicks({ entries, proposedAliases: aliases }, ticked, new Set(explicit))} canAllow={canAllow} onToggle={() => undefined} onToggleAlias={onToggleAlias} />;
}

describe('a proposed alias is a ROW of the list of entries', () => {
  it('is in the SAME list as the command entries, after them, with a checkbox, an Alias badge, the full text and a "used by" line', () => {
    render(<Harness />);
    const list = screen.getByRole('list', { name: 'Entries of the set' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['Entry 1', 'Entry 2', 'Entry 3', 'Entry 4', 'Alias <@flow>', 'Alias <@sbx>', 'Alias <@solo>']);
    const flow = screen.getByTestId('proposed-alias-flow');
    expect(flow).toHaveTextContent(`<@flow> = ${FLOW}`);
    expect(within(flow).getByText('Alias')).toBeInTheDocument();
    expect(flow).toHaveTextContent('used by entries 1, 2');
    expect(within(flow).getByRole('checkbox', { name: 'Select alias <@flow>' })).toBeInTheDocument();
    expect(screen.getByTestId('proposed-alias-sbx')).toHaveTextContent('used by entry 3');
    expect(screen.getByTestId('proposed-alias-solo')).toHaveTextContent('used by no entry of this set');
    // No separate card, no old wording.
    expect(screen.queryByText('New alias')).toBeNull();
    expect(screen.queryByTestId('proposed-aliases')).toBeNull();
  });

  it('keeps the entry numbers stable', () => {
    render(<Harness />);
    expect(screen.getAllByTestId('set-entry').map((e) => e.getAttribute('aria-label'))).toEqual(['Entry 1', 'Entry 2', 'Entry 3', 'Entry 4']);
  });

  it('an alias used by a ticked entry is ticked and LOCKED (disabled) while any ticked entry uses it', () => {
    render(<Harness initial={[1]} />);
    const flow = screen.getByRole('checkbox', { name: 'Select alias <@flow>' });
    expect(flow).toBeChecked();
    expect(flow).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Select alias <@sbx>' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select alias <@sbx>' })).toBeEnabled();
  });

  it('an alias no ticked entry uses is free: ticking it ALONE reports the name', () => {
    const onToggleAlias = vi.fn();
    render(<Harness initial={[4]} onToggleAlias={onToggleAlias} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select alias <@solo>' }));
    expect(onToggleAlias).toHaveBeenCalledWith('solo', true);
  });

  it('an alias ticked alone shows ticked and free; the one of an unticked entry is free again', () => {
    render(<Harness initial={[4]} explicit={['solo', 'sbx']} />);
    expect(screen.getByRole('checkbox', { name: 'Select alias <@solo>' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select alias <@sbx>' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select alias <@sbx>' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'Select alias <@flow>' })).not.toBeChecked();
  });

  it('no admin key: the alias rows are read only, no checkbox, like the entries', () => {
    render(<Harness canAllow={false} />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByTestId('proposed-alias-flow')).toHaveTextContent(`<@flow> = ${FLOW}`);
  });

  it('a definition the policy defines otherwise is a refused row: not tickable, with the fix', () => {
    const bad: ProposedAlias = { name: 'bad', text: '/bin/bad', usedBy: [1], pickable: false, note: 'change it first with machine admin cmd-alias set' };
    render(<AllowSetEntries entries={entries} ticked={new Set()} aliases={[bad]} canAllow onToggle={() => undefined} />);
    const row = screen.getByTestId('proposed-alias-bad');
    expect(row).toHaveAttribute('data-status', 'refused');
    expect(within(row).getByText('Cannot be allowed')).toBeInTheDocument();
    expect(within(row).getByRole('checkbox')).toBeDisabled();
    expect(row).toHaveTextContent('machine admin cmd-alias set');
  });

  it('the used-by line names already allowed entries truthfully (their numbers are the original ones, they are not rows)', () => {
    const all = [entry(1, { proposed: ['flow'] }), entry(2), entry(3), entry(4, { status: 'already-allowed', pickable: false, selected: false, proposed: ['flow'] })];
    const a = (usedBy: number[]): ProposedAlias[] => [{ name: 'flow', text: '/bin/flow', usedBy, pickable: true }];
    const { rerender } = render(<AllowSetEntries entries={all} ticked={new Set()} aliases={a([1, 2, 3, 4])} canAllow onToggle={() => undefined} />);
    expect(screen.getByTestId('proposed-alias-flow')).toHaveTextContent('used by entries 1, 2, 3 (4 already allowed)');
    rerender(<AllowSetEntries entries={all} ticked={new Set()} aliases={a([4])} canAllow onToggle={() => undefined} />);
    expect(screen.getByTestId('proposed-alias-flow')).toHaveTextContent('used by entry 4 (already allowed)');
    rerender(<AllowSetEntries entries={all} ticked={new Set()} aliases={a([1, 2])} canAllow onToggle={() => undefined} />);
    expect(screen.getByTestId('proposed-alias-flow')).toHaveTextContent(/used by entries 1, 2$/);
  });

  it('a hostile text is a text node, never markup', () => {
    render(<AllowSetEntries entries={entries} ticked={new Set()} aliases={[{ name: 'x', text: '<img src=x onerror=alert(1)>', usedBy: [1], pickable: true }]} canAllow onToggle={() => undefined} />);
    expect(screen.getByTestId('proposed-alias-x')).toHaveTextContent('<@x> = <img src=x onerror=alert(1)>');
    expect(document.querySelector('img')).toBeNull();
  });

  it('a set that proposes nothing has no alias row', () => {
    render(<AllowSetEntries entries={entries} ticked={new Set()} canAllow onToggle={() => undefined} />);
    expect(screen.queryByText('Alias')).toBeNull();
  });
});

describe('AllowSetEntries: an entry that uses a proposed alias', () => {
  it('has a badge that says the alias is only proposed, with the full expansion under it', () => {
    render(<AllowSetEntries entries={[entry(1, { text: '<@flow> status', proposed: ['flow'], expanded: `${FLOW} status` })]} ticked={new Set([1])} canAllow onToggle={() => undefined} />);
    const row = screen.getByTestId('set-entry');
    expect(within(row).getByText('Proposed alias')).toBeInTheDocument();
    expect(row).toHaveTextContent(`expands to: ${FLOW} status`);
  });

  it('an alias the policy already defines is not a row: the entry line says it is already defined, nothing to tick', () => {
    render(<AllowSetEntries entries={[entry(1, { text: '<@flow> status <@sbx>', expanded: `${FLOW} status /usr/bin/sbx`, proposed: ['sbx'] })]} ticked={new Set([1])} canAllow onToggle={() => undefined} />);
    expect(screen.getByTestId('set-entry')).toHaveTextContent('(<@flow> already defined)');
    expect(screen.queryByTestId('proposed-alias-flow')).toBeNull();
  });

  it('an entry with a defined alias has no such badge', () => {
    render(<AllowSetEntries entries={[entry(1, { expanded: `${FLOW} status` })]} ticked={new Set()} canAllow onToggle={() => undefined} />);
    expect(screen.queryByText('Proposed alias')).toBeNull();
  });
});

describe('AllowSetReady: the confirmation lists the definitions the body adds', () => {
  const prepared = { fromVersion: 3, toVersion: 4, added: [{ shell: 'sh', command: '<@flow> status' }], renewed: 0, skipped: 0, defaultCount: 2, sizeLine: 'policy size: 1.0 of 64 KiB sealed (2 percent)', peersWithOwnList: [], addedAliases: [{ name: 'flow', text: FLOW }] } as unknown as PreparedSet;
  const context = { target: { uuid: 'u', name: 'desktop' }, adminKeyId: 'k', adminPublicKey: 'p' } as never;
  const ready = (over: Partial<PreparedSet> = {}, pickedCount = 1) => <AllowSetReady setName="flow remote" pickedCount={pickedCount} declinedCount={0} context={context} prepared={{ ...prepared, ...over }} hint={undefined} lifetimeSentence="5 calls" busy={false} error={null} errorNote={null} onCancel={() => undefined} onSubmit={() => undefined} />;

  it('says each added alias in full, as a definition that widens nothing by itself', () => {
    render(ready());
    expect(screen.getByTestId('set-added-alias-flow')).toHaveTextContent(`Defines <@flow> = ${FLOW}`);
  });

  it('says nothing about aliases when the body adds none', () => {
    render(ready({ addedAliases: [] }));
    expect(screen.queryByTestId('set-added-alias-flow')).toBeNull();
  });

  it('an alias signed alone is "Allow 1 alias", never "Allow 0 entries"', () => {
    render(ready({ added: [] }, 0));
    expect(screen.getByLabelText(/Allow 1 alias of flow remote/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Allow 0 entries/)).toBeNull();
  });
});
