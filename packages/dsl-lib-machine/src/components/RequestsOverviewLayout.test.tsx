import React from 'react';
import { encryptAdminKey, generateSigningKeyPair } from '@wadeck-app/machine-core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AbExperiments } from '@wadeck-app/dsl-ui';
import type { AllowSet } from '../lib/allowSetFlow.js';
import { RequestsOverview, type RequestsOverviewProps } from './RequestsOverview.js';
import { toggleMachines } from '../testMachineFilter.js';

// The A/B test `requests-layout` of the Requests page: A = two zones (the held requests as cards, the refused ones in a table per machine), B = ONE table for everything, the default.
// The host of the shell (AbExperiments) owns the dock; without it (an isolated component) the page is the reference A.

const PASSPHRASE = 'correct horse battery staple 7391';
const SELF = '22222222-2222-4222-8222-222222222222';
const LAPTOP = '33333333-3333-4333-8333-333333333333';
const THINK = '11111111-1111-4111-8111-111111111111';
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const NOW = Date.now();

const MACHINES = [
  { uuid: SELF, name: 'midgard2', self: true },
  { uuid: THINK, name: 'thinkcentre' },
  { uuid: LAPTOP, name: 'laptop' },
];
const ALLOW = { available: true, machine: { uuid: SELF, name: 'midgard2' }, note: '' };
const OWN_HELD = [{ id: 'aaaa1111-0000-4000-8000-000000000000', peerText: 'laptop', peer: LAPTOP, shell: 'sh', command: 'ls', secondsLeft: 100, askedText: '5 s ago', askedSecondsAgo: 5, countText: 'waiting now', nextCommand: 'machine admin allow midgard2 --shell sh -- ls', nextWhere: '' }];
const OWN_PENDING = [{ peerText: 'laptop', peer: LAPTOP, shell: 'sh', command: 'df -h', countText: '2 times', firstSeenText: '1 h ago', lastSeenText: '5 min ago', lastSeenAt: Math.floor(NOW / 1000) - 300, nextCommand: 'machine admin allow midgard2 --shell sh -- "df -h"', nextWhere: '' }];
const SET: AllowSet = {
  id: 'set-1',
  name: 'task remote',
  peer: LAPTOP,
  peerText: 'laptop',
  digest: 'abcdef012345',
  secondsLeft: 3000,
  askedSecondsAgo: 90,
  machine: { uuid: SELF, name: 'midgard2' },
  lookNote: '',
  entries: [{ index: 1, id: 'a', shell: 'sh', text: 'uptime', kind: 'exact', hintText: 'no hint', status: 'new', pickable: true, selected: true }],
};
const thinkPage = {
  machine: { uuid: THINK, name: 'thinkcentre' },
  policyMode: 'admin',
  allow: { available: true, machine: { uuid: THINK, name: 'thinkcentre' }, note: '' },
  count: 2,
  waiting: [{ id: 'bbbb2222-0000-4000-8000-000000000000', peerText: 'midgard2', peer: SELF, shell: 'cmd', command: 'hostname', secondsLeft: 540, askedText: '10 s ago', askedSecondsAgo: 10, countText: 'waiting now', nextCommand: 'machine admin allow thinkcentre --shell cmd -- hostname', nextWhere: '' }],
  denyNote: 'x',
  pending: [{ peerText: 'midgard2', peer: SELF, shell: 'cmd', command: 'ver', countText: '1 time', firstSeenText: '1 h ago', lastSeenText: '1 h ago', lastSeenAt: Math.floor(NOW / 1000) - 3600, nextCommand: 'machine admin allow thinkcentre --shell cmd -- ver', nextWhere: '' }],
  pendingTotal: 1,
  chainOk: true,
  chainText: '',
  notes: ['Showing 1 of 3 pending requests (the newest).'],
};
const laptopPage = { ...thinkPage, machine: { uuid: LAPTOP, name: 'laptop' }, allow: { available: true, machine: { uuid: LAPTOP, name: 'laptop' }, note: '' }, count: 0, waiting: [], pending: [], pendingTotal: 0, notes: [] };

const props = (over: Partial<RequestsOverviewProps> = {}): RequestsOverviewProps => ({ self: { uuid: SELF, name: 'midgard2' }, machines: MACHINES, held: OWN_HELD, pending: OWN_PENDING, allow: ALLOW, remote: { available: true, note: '' }, ...over });
// What app-core mounts: the host of the A/B experiments, off in production (the dock is the host's, not ours).
const inShell = (ui: React.ReactElement, enabled = false) => render(<AbExperiments enabled={enabled}>{ui}</AbExperiments>);

beforeEach(() => {
  window.localStorage.clear();
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    if (url === 'GET /api/modules/machine/admin-key') return { file: keyFile };
    if (url === 'POST /api/modules/machine/requests/peek') throw new Error(`${(body as { machine: string }).machine === THINK ? 'thinkcentre' : 'laptop'} does not list you as a recipient of its request notices, so you may not read its requests without the admin key: add this machine with notify-to on the admin machine, or unlock the admin key to list them with a signed request`);
    if (url === 'POST /api/modules/machine/requests/remote') return (body as { machine: string }).machine === THINK ? thinkPage : laptopPage;
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate: vi.fn(async () => undefined), fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
  window.localStorage.clear();
});

describe('requests-layout: which variant the page draws', () => {
  it('is B, the one table, in production (the host does not run experiments) whatever a browser stored', () => {
    window.localStorage.setItem('ab.requests-layout', 'A');
    inShell(<RequestsOverview {...props()} />, false);
    expect(screen.getByRole('columnheader', { name: 'State' })).toBeInTheDocument();
    expect(screen.queryByText('A caller is waiting now')).toBeNull();
  });

  it('is B in the dev dock until a choice is made, and A when the person chose A', () => {
    const { unmount } = inShell(<RequestsOverview {...props()} />, true);
    expect(screen.getByRole('columnheader', { name: 'State' })).toBeInTheDocument();
    unmount();
    window.localStorage.setItem('ab.requests-layout', 'A');
    inShell(<RequestsOverview {...props()} />, true);
    expect(screen.queryByRole('columnheader', { name: 'State' })).toBeNull();
    expect(screen.getByText('A caller is waiting now')).toBeInTheDocument();
  });

  it('is the reference A without the host of the shell (an isolated component)', () => {
    render(<RequestsOverview {...props()} />);
    expect(screen.getByText('A caller is waiting now')).toBeInTheDocument();
  });

  it('puts both variants in the dock of the host', () => {
    inShell(<RequestsOverview {...props()} />, true);
    expect(screen.getByText('Requests layout')).toBeInTheDocument();
  });
});

describe('variant B on the page', () => {
  it('lists the held and the refused requests of this machine in one table, with the machine filter in the row of the other filters', async () => {
    inShell(<RequestsOverview {...props()} />);
    expect(screen.getAllByRole('table')).toHaveLength(1);
    // What waits is shown first; the refused request is behind its chip, All shows both in the one table.
    expect(within(screen.getByRole('table')).getAllByRole('row').slice(1)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    const filters = screen.getByRole('button', { name: 'Waiting now' }).closest('div[class*="flex-wrap"]')?.parentElement as HTMLElement;
    expect(within(filters).getByLabelText('Machine')).toBeInTheDocument();
    expect(within(filters).getByRole('searchbox', { name: 'Search commands' })).toBeInTheDocument();
  });

  it('lists the sets of commands as rows of the same table, no card above it', () => {
    inShell(<RequestsOverview {...props({ sets: [SET] })} />);
    expect(screen.queryByText('Sets of commands: a caller asked for several at once')).toBeNull();
    expect(screen.getByText('Batch')).toBeInTheDocument();
  });

  it('a sets problem is one line naming the machine; the cause and the fix are in its Details', async () => {
    const message = 'The daemon is older than this page and does not know allow sets: update it with `machine cli update` and restart it.';
    inShell(<RequestsOverview {...props({ setsError: message })} />);
    const line = screen.getByText('Sets of commands on midgard2 are not shown.');
    expect(screen.queryByText(/machine cli update/)).toBeNull();
    await userEvent.click(within(line.closest('div.flex-col.gap-1') as HTMLElement).getByRole('button', { name: /Details/ }));
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('does not offer the choice of the style of the Allow (every Allow is the confirmation), but keeps Safer mode', () => {
    inShell(<RequestsOverview {...props()} />);
    expect(screen.queryByRole('radiogroup', { name: /Allow/ })).toBeNull();
    expect(screen.getByRole('switch', { name: /Safer mode/ })).toBeInTheDocument();
  });

  it('after the unlock the requests of the other machines are rows of the same table, from -> to', async () => {
    inShell(<RequestsOverview {...props()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Unlock' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and show' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 20_000 });
    const table = screen.getByRole('table');
    await waitFor(() => expect(within(table).getByText('hostname')).toBeInTheDocument());
    expect(screen.getAllByRole('table')).toHaveLength(1);
    const row = within(table).getAllByRole('row').find((r) => within(r).queryByText('hostname') !== null) as HTMLElement;
    expect(row).toHaveTextContent('midgard2 -> thinkcentre');
    // The refused request of the other machine (behind the All chip), and the line about a cut list, are in the same page.
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(within(table).getByText('ver')).toBeInTheDocument();
    expect(screen.getByText('thinkcentre: Showing 1 of 3 pending requests (the newest).')).toBeInTheDocument();
  }, 30_000);

  it('the machine filter keeps the rows of one machine', async () => {
    inShell(<RequestsOverview {...props()} />);
    await toggleMachines('thinkcentre');
    expect(screen.queryByText('ls')).toBeNull();
    expect(screen.getByText('Nothing is waiting.')).toBeInTheDocument();
  });
});

// #321 WP8: variant B keeps Expired and the history behind two closed Collapsibles, only when they hold something.
describe('variant B: Expired and Recent activity collapsed (#321)', () => {
  const hist = (n: number) => Array.from({ length: n }, (_, i) => ({ at: 5000 - i, whenText: `${i + 1} min ago`, peerText: 'laptop', kind: 'run', text: `ran cmd-${i}`, unverified: false }));
  const expiredNotice = { id: 'eeee0001-0000-4000-8000-000000000000', machine: THINK, machineName: 'thinkcentre', peerText: 'midgard2', peer: SELF, shell: 'sh', command: 'echo 1', commandTruncated: false, state: 'held' as const, secondsLeft: 0, receivedAt: Math.floor(NOW / 1000) };

  it('Recent activity (N) is closed by default and draws no table until it is opened', async () => {
    inShell(<RequestsOverview {...props({ history: hist(8) })} />);
    const toggle = screen.getByRole('button', { name: /Recent activity \(8\)/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('ran cmd-0')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'History of this machine' })).toBeNull();
    await userEvent.click(toggle);
    expect(screen.getByText('ran cmd-0')).toBeInTheDocument();
  });

  it('opened: the 5 newest rows, no Kind column, and a link to the Activity page', async () => {
    inShell(<RequestsOverview {...props({ history: hist(8) })} />);
    await userEvent.click(screen.getByRole('button', { name: /Recent activity \(8\)/ }));
    expect(screen.getByText('ran cmd-4')).toBeInTheDocument();
    expect(screen.queryByText('ran cmd-5')).toBeNull();
    const tables = screen.getAllByRole('table');
    const history = tables[tables.length - 1] as HTMLElement;
    expect(within(history).queryByRole('columnheader', { name: 'Kind' })).toBeNull();
    expect(within(history).getByRole('columnheader', { name: 'What' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'All in Activity' })).toHaveAttribute('href', '/modules/machine/activity');
  });

  it('has no Recent activity without entry (and keeps Show cleared reachable after a Clear history)', async () => {
    const { unmount } = inShell(<RequestsOverview {...props({ history: [] })} />);
    expect(screen.queryByRole('button', { name: /Recent activity/ })).toBeNull();
    unmount();
    inShell(<RequestsOverview {...props({ history: hist(2) })} />);
    await userEvent.click(screen.getByRole('button', { name: /Recent activity \(2\)/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(screen.queryByRole('button', { name: /Recent activity/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show cleared (2)' }));
    expect(screen.getByRole('button', { name: /Recent activity \(2\)/ })).toBeInTheDocument();
  });

  it('Expired (N) is closed by default and absent without notice', async () => {
    const { unmount } = inShell(<RequestsOverview {...props({ held: [], expired: [] })} />);
    expect(screen.queryByRole('button', { name: /Expired/ })).toBeNull();
    unmount();
    inShell(<RequestsOverview {...props({ held: [], expired: [expiredNotice] })} />);
    expect(screen.getByRole('button', { name: /Expired \(1\)/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('expired-row')).toBeNull();
  });
});
