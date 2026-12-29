import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import type { AllowSet } from '../lib/allowSetFlow.js';
import type { HeldRequestRow, PendingRequestRow } from './requestRows.js';
import { RequestsTable, type RequestsTableProps } from './RequestsTable.js';

// The closed field list (MACH-333) of the real requests: the "Allowed fields" column and the table of the open row.
const SELF = '22222222-2222-4222-8222-222222222222';
const PEER = '33333333-3333-4333-8333-333333333333';
const ALLOW = { available: true, machine: { uuid: SELF, name: 'midgard2' }, note: '' };
const open: InputDeclaration = { format: 'json', maxBytes: 4096, chars: ['letters', 'json'] };
const strict: InputDeclaration = {
  ...open,
  fields: [
    { key: 'id', type: { kind: 'uuid' } },
    { key: 'status', type: { kind: 'enum', values: ['todo', 'done'] } },
    { key: 'tasks', type: { kind: 'list', max: 5, fields: [{ key: 'title', type: { kind: 'text', max: 20 } }] } },
    { key: 'order', type: { kind: 'int', min: 0, max: 9 }, optional: true },
    { key: 'note', type: { kind: 'text', max: 9 }, optional: true },
  ],
};
const held = (id: string, command: string, inputDecl?: InputDeclaration): HeldRequestRow => ({ id, peerText: 'laptop', peer: PEER, shell: 'sh', command, secondsLeft: 500, askedText: 'now', askedSecondsAgo: 5, countText: 'waiting now', nextCommand: '', nextWhere: '', ...(inputDecl === undefined ? {} : { inputDecl }) });
const refused: PendingRequestRow = { peerText: 'laptop', peer: PEER, shell: 'sh', command: 'tool refused', countText: '1 time', firstSeenText: 'now', lastSeenText: 'now', nextCommand: '', nextWhere: '', inputDecl: strict };
const setItem = (decls: Array<InputDeclaration | undefined>) => {
  const set: AllowSet = {
    id: 'set-1', name: 'tool set', peer: PEER, peerText: 'laptop', digest: 'abcdef012345', secondsLeft: 3000, machine: { uuid: SELF, name: 'midgard2' }, lookNote: '',
    entries: decls.map((stdin, i) => ({ index: i + 1, id: `e${i}`, shell: 'sh', text: `tool cmd${i}`, kind: 'exact', hintText: 'no hint', status: 'new', pickable: true, selected: true, ...(stdin === undefined ? {} : { stdin }) })),
  };
  return { set, machineRef: 'self', canAllow: true, allowNote: '', fetchedAtMs: Date.now() };
};
const show = (over: Partial<RequestsTableProps>) => render(<RequestsTable selfUuid={SELF} held={[]} refused={[]} allow={ALLOW} initialState="all" {...over} />);
const column = () => screen.queryByRole('columnheader', { name: 'Allowed fields' });
const expand = () => fireEvent.click(screen.getAllByRole('button', { name: 'Expand row' })[0]!);
const rowsOf = (table: HTMLElement) => within(table).getAllByRole('row');

describe('field lists of real requests', () => {
  it('has no column without a field list', () => {
    show({ held: [held('1', 'tool put', open)] });
    expect(column()).toBeNull();
  });

  it('shows 4 fields and counts the rest, an open stdin of another row says it is broad', () => {
    show({ held: [held('1', 'tool put', strict), held('2', 'tool any', open)] });
    expect(column()).toBeTruthy();
    for (const text of ['id: uuid', 'status: todo | done', 'tasks: list <=5', 'tasks[].title: text <=20', '+2 more fields', 'Any JSON (broad)']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.queryByText(/note\?/)).toBeNull();
  });

  it.each([
    ['held', { held: [held('1', 'tool put', strict)] }, 'tool put'],
    ['refused', { refused: [{ machine: ALLOW.machine, allow: ALLOW, rows: [refused] }] }, 'tool refused'],
  ] as const)('the open %s row has the full table', (_kind, over, command) => {
    show(over as unknown as Partial<RequestsTableProps>);
    expect(screen.getByText('+2 more fields')).toBeTruthy();
    expand();
    const table = screen.getByRole('table', { name: `Fields of ${command}` });
    expect(rowsOf(table)).toHaveLength(7);
    expect(within(table).getByRole('row', { name: /note.*text <=9, optional/ })).toBeTruthy();
    expect(within(table).queryByRole('columnheader', { name: 'This request' })).toBeNull();
  });

  it('a set with one command on stdin shows its fields, the open set has the table under the entry', () => {
    show({ sets: [setItem([undefined, strict])] });
    expect(screen.getByText('+2 more fields')).toBeTruthy();
    expand();
    expect(rowsOf(screen.getByRole('table', { name: 'Fields of tool cmd1' }))).toHaveLength(7);
    expect(screen.queryByText(/Only the fields:/)).toBeNull();
  });

  it('a set with several commands on stdin counts them instead of mixing their fields', () => {
    show({ sets: [setItem([strict, open])] });
    expect(screen.getByText('1 of 2 commands with stdin have a field list')).toBeTruthy();
  });
});
