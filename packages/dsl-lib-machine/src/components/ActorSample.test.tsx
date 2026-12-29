import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { AbExperiments } from '@wadeck-app/dsl-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActorVariant } from '../lib/actorSample.js';
import type { HeldRequestRow } from './requestRows.js';
import { RequestsTable } from './RequestsTable.js';

const ALLOW = { available: true, machine: { uuid: '22222222-2222-4222-8222-222222222222', name: 'midgard2' }, note: '' };
const VARIANTS: ActorVariant[] = ['badges', 'from', 'columns', 'viewer', 'grouped'];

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
const withStdin = (format: 'json' | 'text', actor: string, payload: string): Partial<HeldRequestRow> => ({
  inputDecl: { format, maxBytes: 65536, chars: format === 'json' ? ['letters', 'digits', 'space', 'json'] : ['letters', 'digits', 'space', 'punct'] },
  actorSample: { actor, payload },
});
// Made-up rows as GET /requests of the data scenario serves them.
const ACTOR_ROWS: HeldRequestRow[] = [
  held(1, 'task create', withStdin('json', 'task', '{"title":"Fix the login page"}')),
  held(2, 'task import', withStdin('text', 'task', 'x'.repeat(8000))),
  held(3, 'task comment 42', withStdin('text', 'task', 'Reproduced')),
  held(4, 'flow report r81', withStdin('text', 'flow', 'Done')),
  held(5, 'flow status r81', { actorSample: { actor: 'flow' } }),
];

const show = (variant: ActorVariant, { dock = true, rows = ACTOR_ROWS } = {}) => {
  localStorage.setItem('ab.actor-command', variant);
  return render(
    <AbExperiments enabled={dock}>
      <RequestsTable selfUuid={ALLOW.machine.uuid} held={rows} refused={[]} allow={ALLOW} />
    </AbExperiments>,
  );
};
const allows = () => screen.getAllByRole('button', { name: 'Allow' });
const expand = (i: number) => fireEvent.click(screen.getAllByRole('button', { name: 'Expand row' })[i]!);

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('actor command samples', () => {
  it('shows no sample on requests without actor data', () => {
    show('columns', { rows: [held(1, 'uname -a')] });
    expect(allows()).toHaveLength(1);
    expect(screen.queryByText('sample')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Actor' })).toBeNull();
  });

  it('marks actor rows as sample and signs nothing, even without the A/B dock', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    show('columns', { dock: false });
    // The default variant: the stored choice belongs to the dock.
    expect(screen.queryByRole('columnheader', { name: 'Actor' })).toBeNull();
    expect(screen.getAllByText('sample')).toHaveLength(5);
    fireEvent.click(allows()[0]!);
    expect(within(screen.getByRole('dialog')).getByText('Sample: nothing is signed.')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(VARIANTS)('variant %s: rows name the actor and show no payload block until asked', (variant) => {
    show(variant);
    expect(allows()).toHaveLength(variant === 'grouped' ? 2 : 5);
    // Where the actor is named, three times for the three commands of "task" (once when grouped).
    const named = { badges: () => screen.getAllByText('actor: task'), from: () => screen.getAllByText('actor: task'), columns: () => screen.getAllByText('task'), viewer: () => screen.getAllByRole('button', { name: /^Payload for task/ }), grouped: () => screen.getAllByText('actor: task') }[variant]();
    expect(named).toHaveLength(variant === 'grouped' ? 1 : 3);
    expect(screen.queryByTestId('actor-payload')).toBeNull();
  });

  it.each(VARIANTS)('variant %s: Allow opens the look-alike, signs nothing and calls no backend', (variant) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    show(variant);
    fireEvent.click(allows()[0]!);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Sample: nothing is signed.')).toBeTruthy();
    expect(within(dialog).getByText('task create')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign and allow' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each<ActorVariant>(['badges', 'from', 'columns'])('variant %s: the open row shows the JSON indented, a large payload cut at 4 KiB', (variant) => {
    show(variant);
    expand(0);
    expect(screen.getByTestId('actor-payload').textContent).toContain('\n  "title": "Fix the login page"');
    // Row 0 now reads "Collapse row": the first "Expand row" left is the second row.
    expand(0);
    expect(screen.getByText(/Cut: the first 4 KiB of/)).toBeTruthy();
  });

  it('shows an excerpt of the payload on the row in the "from" variant', () => {
    show('from');
    expect(screen.getByText(/^stdin: \{"title":"Fix the login page"/)).toBeTruthy();
  });

  it('has Actor and Payload columns in the "columns" variant', () => {
    show('columns');
    expect(screen.getByRole('columnheader', { name: 'Actor' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Payload' })).toBeTruthy();
    expect(screen.getByText('No payload')).toBeTruthy();
  });

  it('opens the payload in a dialog from the row in the "viewer" variant', () => {
    show('viewer');
    fireEvent.click(screen.getAllByRole('button', { name: /^Payload for task/ })[0]!);
    expect(within(screen.getByRole('dialog')).getByTestId('actor-payload').textContent).toContain('Fix the login page');
  });

  it('lists the commands of an actor in one row and leaves an unticked one out of the Allow ("grouped")', () => {
    show('grouped');
    expand(0);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select task import' }));
    fireEvent.click(allows()[0]!);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('task create')).toBeTruthy();
    expect(within(dialog).queryByText('task import')).toBeNull();
  });
});
