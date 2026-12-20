import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AllowSetEntry, PreparedSet } from '../lib/allowSetFlow.js';
import { AllowSetEntries } from './AllowSetEntries.js';
import { AllowSetReady } from './AllowSetReady.js';
import { ProposedAliases } from './ProposedAliases.js';

// #388: the definitions a set PROPOSES are shown in FULL with the entries that use them, before anything is ticked and again in the confirmation. A proposal grants nothing:
// the text is a caller's, shown as text nodes only; only the signed policy defines an alias.

const FLOW = '/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow';
const aliases = [
  { name: 'flow', text: FLOW, usedBy: [1, 2] },
  { name: 'sbx', text: '/usr/bin/sbx', usedBy: [3] },
];

describe('ProposedAliases', () => {
  it('shows every definition in FULL (never cut) with the entries that use it', () => {
    render(<ProposedAliases aliases={aliases} />);
    const flow = screen.getByTestId('proposed-alias-flow');
    expect(flow).toHaveTextContent(`<@flow> = ${FLOW}`);
    expect(flow).toHaveTextContent('Used by entries 1, 2');
    expect(screen.getByTestId('proposed-alias-sbx')).toHaveTextContent('Used by entry 3');
  });

  it('says that nothing is defined until the owner signs', () => {
    render(<ProposedAliases aliases={aliases} />);
    expect(screen.getByTestId('proposed-aliases')).toHaveTextContent(/signing an entry that uses one signs its definition/i);
  });

  it('with the ticks: a definition used by a ticked entry is signed, one that no ticked entry uses is NOT', () => {
    render(<ProposedAliases aliases={aliases} ticked={new Set([1])} />);
    expect(screen.getByTestId('proposed-alias-flow')).toHaveTextContent('Signed with the ticked entries');
    expect(screen.getByTestId('proposed-alias-sbx')).toHaveTextContent('No ticked entry uses it: it is not signed');
  });

  it('renders nothing when the set proposes nothing', () => {
    const { container } = render(<ProposedAliases aliases={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('a hostile text is a text node, never markup', () => {
    render(<ProposedAliases aliases={[{ name: 'x', text: '<img src=x onerror=alert(1)>', usedBy: [1] }]} />);
    expect(screen.getByTestId('proposed-alias-x')).toHaveTextContent('<@x> = <img src=x onerror=alert(1)>');
    expect(document.querySelector('img')).toBeNull();
  });
});

const entry = (over: Partial<AllowSetEntry>): AllowSetEntry => ({ index: 1, id: 'e1', shell: 'sh', text: '<@flow> status', kind: 'exact', hintText: '5 calls', status: 'new', pickable: true, selected: true, ...over });

describe('AllowSetEntries: an entry that uses a proposed alias', () => {
  it('has a badge that says the alias is only proposed, with the full expansion under it', () => {
    render(<AllowSetEntries entries={[entry({ proposed: ['flow'], expanded: `${FLOW} status` })]} ticked={new Set([1])} canAllow onToggle={() => undefined} />);
    const row = screen.getByTestId('set-entry');
    expect(within(row).getByText('Proposed alias')).toBeInTheDocument();
    expect(row).toHaveTextContent(`expands to: ${FLOW} status`);
  });

  it('an entry with a defined alias has no such badge', () => {
    render(<AllowSetEntries entries={[entry({ expanded: `${FLOW} status` })]} ticked={new Set()} canAllow onToggle={() => undefined} />);
    expect(screen.queryByText('Proposed alias')).toBeNull();
  });
});

describe('AllowSetReady: the confirmation lists the definitions the body adds', () => {
  const prepared = { fromVersion: 3, toVersion: 4, added: [{ shell: 'sh', command: '<@flow> status' }], renewed: 0, skipped: 0, defaultCount: 2, sizeLine: 'policy size: 1.0 of 64 KiB sealed (2 percent)', peersWithOwnList: [], addedAliases: [{ name: 'flow', text: FLOW }] } as unknown as PreparedSet;
  const context = { target: { uuid: 'u', name: 'desktop' }, adminKeyId: 'k', adminPublicKey: 'p' } as never;

  it('says each added alias in full, as a definition that widens nothing by itself', () => {
    render(<AllowSetReady setName="flow remote" pickedCount={1} declinedCount={0} context={context} prepared={prepared} hint={undefined} lifetimeSentence="5 calls" busy={false} error={null} errorNote={null} onCancel={() => undefined} onSubmit={() => undefined} />);
    const line = screen.getByTestId('set-added-alias-flow');
    expect(line).toHaveTextContent(`Defines <@flow> = ${FLOW}`);
  });

  it('says nothing about aliases when the body adds none', () => {
    render(<AllowSetReady setName="flow remote" pickedCount={1} declinedCount={0} context={context} prepared={{ ...prepared, addedAliases: [] }} hint={undefined} lifetimeSentence="5 calls" busy={false} error={null} errorNote={null} onCancel={() => undefined} onSubmit={() => undefined} />);
    expect(screen.queryByTestId('set-added-alias-flow')).toBeNull();
  });
});
