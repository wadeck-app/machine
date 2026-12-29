import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import type { InputField } from '@wadeck-app/machine-core/src/inputFields.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HeldRequestRow } from './requestRows.js';
import { RequestsTable } from './RequestsTable.js';

const ALLOW = { available: true, machine: { uuid: '22222222-2222-4222-8222-222222222222', name: 'midgard2' }, note: '' };

const held = (i: number, command: string, extra: Partial<HeldRequestRow> = {}): HeldRequestRow => ({
  id: `req-${i}`,
  peerText: 'thinkcentre',
  peer: '33333333-3333-4333-8333-333333333333',
  shell: 'sh',
  command,
  secondsLeft: 900,
  askedText: '1 min ago',
  askedSecondsAgo: 60 + i,
  countText: 'waiting now',
  nextCommand: '',
  nextWhere: '',
  ...extra,
});
const json: InputDeclaration = { format: 'json', maxBytes: 4096, chars: ['letters', 'digits', 'space', 'json', 'punct'] };
const sent = (actor: string, values: object, fields?: InputField[]): Partial<HeldRequestRow> => ({ inputDecl: { ...json, ...(fields === undefined ? {} : { fields }) }, actorSample: { actor, payload: JSON.stringify(values) } });
const TASK: InputField[] = [{ key: 'title', type: { kind: 'text', max: 120 } }, { key: 'priority', type: { kind: 'enum', values: ['low', 'normal', 'high'] } }];
// Made-up rows as GET /requests of the data scenario serves them.
const ACTOR_ROWS: HeldRequestRow[] = [
  held(1, 'task create', sent('task', { title: 'Fix the login page', priority: 'high' }, TASK)),
  held(2, 'task import', sent('task', { tasks: [{ title: 'Migrate settings', priority: 'low' }] }, [{ key: 'tasks', type: { kind: 'list', max: 50, fields: TASK } }])),
  held(3, 'flow status', { actorSample: { actor: 'flow' } }),
  held(4, 'queue push', sent('queue', { queue: 'builds' }, [{ key: 'queue', type: { kind: 'name' } }, { key: 'delay', type: { kind: 'duration' }, optional: true }])),
  held(5, 'task comment 42', { inputDecl: { format: 'text', maxBytes: 4096, chars: ['letters', 'digits', 'space', 'punct'] }, actorSample: { actor: 'task', payload: 'Ready for review.' } }),
  held(6, 'flow event r81', sent('flow', { event: 'artifact-published' })),
];

const show = (rows = ACTOR_ROWS) => render(<RequestsTable selfUuid={ALLOW.machine.uuid} held={rows} refused={[]} allow={ALLOW} />);
const allows = () => screen.getAllByRole('button', { name: 'Allow' });
const expand = (i: number) => fireEvent.click(screen.getAllByRole('button', { name: 'Expand row' })[i]!);
const badge = (actor: string) => screen.getAllByText(actor, { exact: true });

afterEach(() => vi.unstubAllGlobals());

describe('actor command samples', () => {
  it('shows no sample, no Actor and no fields column on requests without actor data', () => {
    show([held(1, 'uname -a')]);
    expect(allows()).toHaveLength(1);
    expect(screen.queryByText('sample')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Actor' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Allowed fields' })).toBeNull();
  });

  it('names the actor only in the Actor column, one colour per actor', () => {
    show();
    expect(screen.getByRole('columnheader', { name: 'Actor' })).toBeTruthy();
    expect(badge('task')).toHaveLength(3);
    expect(badge('flow')).toHaveLength(2);
    expect(screen.queryByText(/actor:/)).toBeNull();
    const colours = ['task', 'flow', 'queue'].map((a) => badge(a)[0]!.getAttribute('style'));
    expect(new Set(colours).size).toBe(3);
    expect(badge('task').every((b) => b.getAttribute('style') === colours[0])).toBe(true);
  });

  // The badge wrapped into an unreadable pill in the narrow Command cell at 1024 px.
  it('shows the field rules and the open stdin in their own column', () => {
    show();
    expect(screen.getAllByText('sample')).toHaveLength(6);
    expect(screen.getByRole('columnheader', { name: 'Allowed fields' })).toBeTruthy();
    for (const text of ['delay?: duration', 'Any text (broad)', 'Any JSON (broad)', 'No payload']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.queryByTestId('stdin-badge')).toBeNull();
  });

  it('shows each value against its rule in the open row', () => {
    show();
    expand(0);
    const table = screen.getByRole('table', { name: 'Fields of task create' });
    expect(within(table).getByRole('row', { name: /priority.*low \| normal \| high.*high/ })).toBeTruthy();
  });

  it('shows the values of the items of a list and "-" for an absent field', () => {
    show([ACTOR_ROWS[1]!, ACTOR_ROWS[3]!]);
    expand(0);
    const list = screen.getByRole('table', { name: 'Fields of task import' });
    expect(within(list).getByRole('row', { name: /tasks list <=50 1 items/ })).toBeTruthy();
    expect(within(list).getByRole('row', { name: /tasks\[\]\.title.*Migrate settings/ })).toBeTruthy();
    // The first row is open: its button is "Collapse row" now.
    expand(0);
    expect(within(screen.getByRole('table', { name: 'Fields of queue push' })).getByRole('row', { name: /delay duration, optional -/ })).toBeTruthy();
  });

  it('shows the payload of an open stdin in the open row', () => {
    show(ACTOR_ROWS.slice(4, 5));
    expand(0);
    expect(screen.getByText('Ready for review.')).toBeTruthy();
  });

  it('opens a look-alike on Allow: it lists the field rules, signs nothing and calls no backend', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    show();
    fireEvent.click(allows()[0]!);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('task create')).toBeTruthy();
    expect(within(dialog).getByText('low | normal | high')).toBeTruthy();
    expect(within(dialog).getByText('text <=120')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign and allow' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
