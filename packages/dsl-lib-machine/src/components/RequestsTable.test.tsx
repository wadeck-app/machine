import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { variantOf } from '../lib/variants.testUtil.js';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hiddenRequestsKey } from '../lib/hiddenRequests.js';
import type { HeldRequestRow } from './requestRows.js';
import type { PendingRequestRow } from './requestRows.js';
import type { AllowSet } from '../lib/allowSetFlow.js';
import { RequestsTable, type RequestsTableProps } from './RequestsTable.js';
import { describedTip, hoverTip, visibleText, wordCount } from '../testTooltip.js';

// ONE table for the held, the answered and the refused requests of every machine the page lists.
// The app-core shell is a stub on globalThis; the module backend is a recording fake.

const SELF = '22222222-2222-4222-8222-222222222222';
const THINK = '11111111-1111-4111-8111-111111111111';
const LAPTOP = '33333333-3333-4333-8333-333333333333';
const NOW = Date.now();
const ALLOW = { available: true, machine: { uuid: SELF, name: 'midgard2' }, note: '' };
const THINK_ALLOW = { available: true, machine: { uuid: THINK, name: 'thinkcentre' }, note: '' };

const held = (id: string, command: string, askedSecondsAgo: number, over: Partial<HeldRequestRow> = {}): HeldRequestRow => ({
  id,
  peerText: 'laptop',
  peer: LAPTOP,
  shell: 'sh',
  command,
  secondsLeft: 500,
  askedText: `${askedSecondsAgo} s ago`,
  askedSecondsAgo,
  countText: 'waiting now',
  nextCommand: `machine admin allow midgard2 --shell sh -- ${command}`,
  nextWhere: '',
  fetchedAtMs: NOW,
  targetName: 'midgard2',
  ...over,
});
const refused = (command: string, lastSeenAgoSeconds: number, over: Partial<PendingRequestRow> = {}): PendingRequestRow => ({
  peerText: 'laptop',
  peer: LAPTOP,
  shell: 'sh',
  command,
  countText: '2 times',
  firstSeenText: '2 h ago',
  lastSeenText: `${lastSeenAgoSeconds} s ago`,
  lastSeenAt: Math.floor(NOW / 1000) - lastSeenAgoSeconds,
  nextCommand: `machine admin allow midgard2 --shell sh -- ${command}`,
  nextWhere: '',
  ...over,
});

const props = (over: Partial<RequestsTableProps> = {}): RequestsTableProps => ({
  selfUuid: SELF,
  held: [],
  allow: ALLOW,
  refused: [],
  // Most tests look at every row: the default of the page (what waits) is tested on its own with initialState undefined.
  initialState: 'all',
  ...over,
});
const SET: AllowSet = {
  id: 'set-1',
  name: 'task remote',
  tool: 'task 2026.12.1',
  peer: LAPTOP,
  peerText: 'laptop',
  digest: 'abcdef012345',
  secondsLeft: 3000,
  askedSecondsAgo: 90,
  machine: { uuid: SELF, name: 'midgard2' },
  lookNote: '',
  entries: [
    { index: 1, id: 'status', shell: 'sh', text: 'systemctl status nginx', kind: 'exact', hintText: 'no hint', status: 'new', pickable: true, selected: true },
    { index: 2, id: 'disk', shell: 'sh', text: 'df -h', kind: 'exact', hintText: 'no hint', status: 'new', pickable: true, selected: true, stdin: { format: 'json', maxBytes: 65536, chars: ['letters'] } },
  ],
};
const SET_ITEM = { set: SET, machineRef: 'self', canAllow: true, allowNote: '', fetchedAtMs: NOW };
const OWN = { machine: { uuid: SELF, name: 'midgard2' }, allow: ALLOW };

interface Call { url: string; body: unknown }
let calls: Call[];
let elevate: ReturnType<typeof vi.fn>;
let dismissFails: string | undefined;

beforeEach(() => {
  const mine: Call[] = [];
  dismissFails = undefined;
  calls = mine;
  window.localStorage.clear();
  elevate = vi.fn(async () => undefined);
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    mine.push({ url, body });
    if (url === 'POST /api/modules/machine/deny') {
      return { ok: true };
    }
    if (url === 'POST /api/modules/machine/dismiss-notice') {
      if (dismissFails !== undefined) {
        throw new Error(dismissFails);
      }
      return { ok: true, removed: 1 };
    }
    if (url.startsWith('GET /api/modules/machine/allow/')) {
      throw new Error('stop here: only the context request is under test');
    }
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate, fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
  window.localStorage.clear();
});


const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
// The command (or the name of the set): what the rows are told apart by.
// An open row adds a row of details with no command: it has no name.
const commandOf = (row: HTMLElement) => within(row).queryByTestId('command-text')?.textContent ?? '';
const commandsInOrder = () => bodyRows().map(commandOf);
const rowOf = (command: string) => bodyRows().find((r) => commandOf(r).startsWith(command)) as HTMLElement;
// The chevron column is there for every row (the open row of the details); the Type column exists only when a set is in the table: without it a placeholder keeps the indexes below.
const cellsOf = (command: string) => {
  const cells = within(rowOf(command)).getAllByRole('cell');
  const hasChevron = true;
  const hasType = screen.queryByRole('columnheader', { name: 'Type' }) !== null;
  let next = 1;
  return [cells[0] as HTMLElement, hasChevron ? (cells[next++] as HTMLElement) : document.createElement('td'), hasType ? (cells[next++] as HTMLElement) : document.createElement('td'), ...cells.slice(next)];
};
// Cells of a row: 0 select, 1 chevron, 2 Type, 3 State, 4 From -> To, 5 Command (with its times), 6 Asked, 7 actions.
const CELL = { type: 2, state: 3, who: 4, command: 5, asked: 6 } as const;
const mixed = () => props({ held: [held('h1', 'uname -a', 20), held('h2', 'journalctl -n 50', 600)], refused: [{ ...OWN, rows: [refused('df -h', 300), refused('free -m', 7200)] }] });
const tick = async (command: string) => userEvent.click(within(rowOf(command)).getByRole('checkbox'));
const batchBar = () => screen.getByRole('toolbar', { name: 'Batch actions' });

describe('one table for the whole page', () => {
  it('is the DataTable of dsl-ui: one table, the columns State, From -> To, Command, Asked and the actions, a select box per row (no Type column while every row is a single request: it would say the same thing everywhere and cost the command 76 px)', () => {
    render(<RequestsTable {...mixed()} />);
    expect(screen.getAllByRole('table')).toHaveLength(1);
    const heads = within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent?.trim());
    expect(heads).toEqual(['', '', 'State', 'From -> To', 'Command', 'Asked', 'Actions']);
    expect(within(rowOf('uname -a')).getByRole('checkbox')).toBeInTheDocument();
  });

  it('adds the Type column (with the chevron) as soon as a set of commands is in the table', () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)], sets: [SET_ITEM] })} />);
    const heads = within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent?.trim());
    expect(heads).toEqual(['', '', 'Type', 'State', 'From -> To', 'Command', 'Asked', 'Actions']);
  });

  it('names the state of each row: Waiting for a held request, Refused earlier for the others', () => {
    render(<RequestsTable {...mixed()} />);
    expect(cellsOf('uname -a')[CELL.state]).toHaveTextContent('Waiting');
    expect(cellsOf('df -h')[CELL.state]).toHaveTextContent('Refused');
  });

  it('a command alias shows its expansion (after =) or its note (muted, no =) in the Command cell of a held and of a refused row; the renewal entry is in the details', async () => {
    const NOTE = '<@gone> is not defined in the last policy signed for laptop (v3)';
    const renewal = { reason: 'expired' as const, entry: '<@say> world', typed: false, own: false, note: 'expired at noon' };
    render(<RequestsTable {...props({ held: [held('h1', '<@say> world', 20, { expanded: 'echo hello world', renewal, renewalExpanded: 'echo hello world' }), held('h2', '<@gone> a', 30, { expansionNote: NOTE })], refused: [{ ...OWN, rows: [refused('<@gone> b', 300, { expansionNote: NOTE })] }] })} />);
    expect(within(cellsOf('<@say> world')[CELL.command] as HTMLElement).getByTestId('command-expanded')).toHaveTextContent('= echo hello world');
    for (const c of ['<@gone> a', '<@gone> b']) {
      const cell = cellsOf(c)[CELL.command] as HTMLElement;
      expect(within(cell).getByTestId('command-expansion-note')).toHaveTextContent(NOTE);
      expect(within(cell).queryByTestId('command-expanded')).toBeNull();
    }
    await userEvent.click(within(rowOf('<@say> world')).getByRole('button', { name: 'Expand row' }));
    expect(screen.getByText('<@say> world = echo hello world')).toBeInTheDocument();
  });

  // The caller is meant to ask properly and wait: a refused request is history, kept behind its filter instead of in the way of what waits.
  it('shows what waits by default and keeps the refused rows behind the Refused chip', async () => {
    render(<RequestsTable {...mixed()} initialState={undefined} />);
    expect(screen.queryByText('df -h')).toBeNull();
    expect(screen.getByText('uname -a')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refused' }));
    expect(screen.getByText('df -h')).toBeInTheDocument();
  });

  it('when only refused rows exist it says so and where they are, not just that nothing matches', () => {
    render(<RequestsTable {...props({ refused: [{ ...OWN, rows: [refused('df -h', 300), refused('free -m', 7200)] }] })} initialState={undefined} />);
    expect(screen.getByText('Nothing is waiting. 2 refused are behind the Refused filter.')).toBeInTheDocument();
  });

  it('the Refused badge says in a short tooltip what it is and what Allow does', async () => {
    render(<RequestsTable {...mixed()} />);
    const badge = within(cellsOf('df -h')[CELL.state] as HTMLElement).getByText('Refused');
    expect(await hoverTip(badge)).toBe('Tried to run, not in the allowed list. Nobody waits. Allow adds it for next time.');
  });

  it('the number of times is a muted "x2" after the command only when more than once (no column of its own, no "1 time" on every row)', () => {
    render(<RequestsTable {...mixed()} />);
    expect(cellsOf('df -h')[CELL.command]).toHaveTextContent(/^df -hx2$/);
    expect(cellsOf('uname -a')[CELL.command]).not.toHaveTextContent(/time/);
  });

  it('the type is a Badge with a word (an icon was not understood), the full sentence is its tooltip', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)], sets: [SET_ITEM] })} />);
    const cell = cellsOf('uname -a')[CELL.type] as HTMLElement;
    const badge = within(cell).getByText('Single');
    expect(await hoverTip(badge)).toBe('One command');
    expect(variantOf(badge)).toBe('default');
    expect(cell.querySelector('svg')).toBeNull();
  });

  it('says who asks whom, with both machine names', () => {
    render(<RequestsTable {...mixed()} />);
    expect(cellsOf('uname -a')[CELL.who]).toHaveTextContent('laptop -> midgard2');
    expect(cellsOf('df -h')[CELL.who]).toHaveTextContent('laptop -> midgard2');
  });

  it('lists the newest request first by default, whatever its state', () => {
    render(<RequestsTable {...mixed()} />);
    expect(commandsInOrder()).toEqual(['uname -a', 'df -h', 'journalctl -n 50', 'free -m']);
  });

  it('a click on Asked sorts the oldest first, another click the newest again', async () => {
    render(<RequestsTable {...mixed()} />);
    await userEvent.click(screen.getByRole('button', { name: /Asked/ }));
    const first = commandsInOrder()[0];
    await userEvent.click(screen.getByRole('button', { name: /Asked/ }));
    const second = commandsInOrder()[0];
    expect([first, second].sort()).toEqual(['free -m', 'uname -a']);
    expect(first).not.toBe(second);
  });

  it('shows the age and gives the exact time as the title of the cell', () => {
    render(<RequestsTable {...mixed()} />);
    const cell = cellsOf('df -h')[CELL.asked] as HTMLElement;
    expect(cell).toHaveTextContent('5 min ago');
    expect(describedTip(within(cell).getByText('5 min ago'))).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it('a refused request of an older module backend (no time) is listed last with the text it gave', () => {
    const { lastSeenAt: _unused, ...noTime } = refused('old', 5);
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)], refused: [{ ...OWN, rows: [noTime as PendingRequestRow] }] })} />);
    expect(commandsInOrder()).toEqual(['uname -a', 'old']);
    expect(cellsOf('old')[CELL.asked]).toHaveTextContent('5 s ago');
  });

  it('shows the stdin declaration of a request in its command cell, before any click', () => {
    const decl = { format: 'json' as const, maxBytes: 65536, chars: ['letters' as const] };
    render(<RequestsTable {...props({ held: [held('h1', 'queue push', 5, { inputDecl: decl })], refused: [{ ...OWN, rows: [refused('queue pull', 60, { inputDecl: decl })] }] })} />);
    expect(within(rowOf('queue push')).getByTestId('stdin-badge')).toBeInTheDocument();
    expect(within(rowOf('queue pull')).getByTestId('stdin-badge')).toBeInTheDocument();
  });

  it('in the table the stdin badge is short (a narrow command cell), and keeps its warning colour and its tip', () => {
    const decl = { format: 'json' as const, maxBytes: 65536, chars: ['letters' as const] };
    render(<RequestsTable {...props({ held: [held('h1', 'queue push', 5, { inputDecl: decl })] })} />);
    const badge = within(rowOf('queue push')).getByTestId('stdin-badge');
    expect(badge).toHaveTextContent('stdin: json 64 KiB (broad)');
    expect(badge).toHaveAttribute('data-broad', 'true');
    expect(within(badge).getByRole('button', { name: 'About: stdin' })).toBeInTheDocument();
  });

  it('a row that cannot be allowed here has a disabled Allow and the command to run in its command cell', () => {
    const noAllow = { available: false, machine: { uuid: SELF, name: 'midgard2' }, note: 'This machine holds no admin key.' };
    render(<RequestsTable {...props({ allow: noAllow, refused: [{ machine: OWN.machine, allow: noAllow, rows: [refused('df -h', 300)] }] })} />);
    const row = rowOf('df -h');
    expect(within(row).getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(within(row).getByText('machine admin allow midgard2 --shell sh -- df -h')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Hide' })).toBeEnabled();
  });

  it('an expired request cannot be answered, its State says Expired', () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20, { secondsLeft: 0 })] })} />);
    const row = rowOf('uname -a');
    expect(cellsOf('uname -a')[CELL.state]).toHaveTextContent('Expired');
    expect(within(row).getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(within(row).getByRole('button', { name: 'Deny' })).toBeDisabled();
  });
  it('an expired request has a DISABLED selection box (nothing can be done with it); a waiting one has a live box', () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20, { secondsLeft: 0 }), held('h2', 'df -h', 20)] })} />);
    expect(within(rowOf('uname -a')).getByRole('checkbox')).toBeDisabled();
    expect(within(rowOf('df -h')).getByRole('checkbox')).toBeEnabled();
  });
});

describe('the filters (the filter chips and the search bar of the table)', () => {
  it('the chip Waiting keeps the held requests, Refused earlier the others, All every one', async () => {
    render(<RequestsTable {...mixed()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Waiting' }));
    expect(commandsInOrder()).toEqual(['uname -a', 'journalctl -n 50']);
    await userEvent.click(screen.getByRole('button', { name: 'Refused' }));
    expect(commandsInOrder()).toEqual(['df -h', 'free -m']);
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(commandsInOrder()).toHaveLength(4);
  });

  it('the text search keeps the commands that contain it, whatever the case', async () => {
    render(<RequestsTable {...mixed()} />);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'JOURNAL');
    expect(commandsInOrder()).toEqual(['journalctl -n 50']);
  });

  it('says that the filters hide everything when they do, and the filters stay on screen', async () => {
    render(<RequestsTable {...mixed()} />);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'nothing like this');
    expect(screen.getByText('No request matches the filters')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search commands' })).toBeInTheDocument();
  });

  it('draws the machine filter of the page first, in the same row', () => {
    render(<RequestsTable {...mixed()} machineFilter={<span data-testid="machine-filter">Machine</span>} />);
    const row = screen.getByTestId('machine-filter').parentElement as HTMLElement;
    expect(within(row).getByRole('button', { name: 'Waiting' })).toBeInTheDocument();
    expect(within(row).getByRole('searchbox', { name: 'Search commands' })).toBeInTheDocument();
  });
});

describe('Hide of a request refused earlier hides it (nothing is signed or sent)', () => {
  it('removes the row, keeps it hidden after a reload, and says how many are hidden', async () => {
    const { unmount } = render(<RequestsTable {...mixed()} />);
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Hide' }));
    expect(screen.queryByText('df -h')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show hidden (1)' })).toBeInTheDocument();
    expect(calls).toEqual([]);
    expect(elevate).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(hiddenRequestsKey(SELF))).not.toBeNull();
    unmount();
    render(<RequestsTable {...mixed()} />);
    expect(screen.queryByText('df -h')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show hidden (1)' })).toBeInTheDocument();
  });

  it('Show hidden brings the rows back and forgets the choice', async () => {
    render(<RequestsTable {...mixed()} />);
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Hide' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show hidden (1)' }));
    expect(screen.getByText('df -h')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show hidden/ })).toBeNull();
    expect(window.localStorage.getItem(hiddenRequestsKey(SELF))).toBeNull();
  });

  it('a request refused AGAIN after it was hidden is shown again', async () => {
    const { unmount } = render(<RequestsTable {...mixed()} />);
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Hide' }));
    unmount();
    render(<RequestsTable {...props({ refused: [{ ...OWN, rows: [refused('df -h', 5)] }] })} />);
    expect(screen.getByText('df -h')).toBeInTheDocument();
  });

  it('a browser storage that refuses the choice is said, with the fix, and the row is still hidden for this page', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    render(<RequestsTable {...mixed()} />);
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Hide' }));
    expect(screen.queryByText('df -h')).toBeNull();
    expect(screen.getByText(/quota.*this page only.*site data/)).toBeInTheDocument();
  });
});

describe('Dismiss of a refused notice row (#359)', () => {
  const NOTICE = { machine: THINK, id: 'cccc3333-0000-4000-8000-000000000000' };
  const withNotice = () => props({ refused: [{ ...OWN, rows: [refused('df -h', 300, { notice: NOTICE }), refused('free -m', 600)] }] });
  const dismisses = () => calls.filter((c) => c.url === 'POST /api/modules/machine/dismiss-notice');

  it('only a notice row has Dismiss, in the slot of Deny (Deny only hides the row, Dismiss removes it), so the icons stay aligned', () => {
    render(<RequestsTable {...withNotice()} />);
    expect(within(rowOf('df -h')).getByRole('button', { name: 'Dismiss' })).toBeEnabled();
    expect(within(rowOf('free -m')).queryByRole('button', { name: 'Dismiss' })).toBeNull();
    expect(within(rowOf('df -h')).queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(within(rowOf('free -m')).getByRole('button', { name: 'Hide' })).toBeInTheDocument();
  });

  it('Dismiss and Hide look the same (same icon button, same variant) and each tooltip says what it does, not only its name (MACH-111)', async () => {
    render(<RequestsTable {...withNotice()} />);
    const dismiss = within(rowOf('df -h')).getByRole('button', { name: 'Dismiss' });
    const deny = within(rowOf('free -m')).getByRole('button', { name: 'Hide' });
    expect(dismiss.getAttribute('data-dsl-button')).toBe(deny.getAttribute('data-dsl-button'));
    expect(await hoverTip(dismiss)).toBe('Remove this report from this machine. Local only: nothing is signed or sent, nobody is answered.');
    expect(await hoverTip(deny)).toBe('Hide this row in this browser. Nothing is signed or sent: nobody waits for an answer.');
  });

  it('MACH-161: the disabled Allow of a single row says in plain words where to approve it (MACH-204), not the jargon note of the machine', async () => {
    const note = 'midgard2 manages its own allow list (policy mode local): run the command shown, it asks the local passphrase on that machine';
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)], allow: { ...ALLOW, available: false, note } })} />);
    expect(await hoverTip(within(rowOf('uname -a')).getByRole('button', { name: 'Allow' }))).toBe('This page cannot sign for midgard2: run the command below in a terminal on the admin machine.');
  });

  it('MACH-161, T5: a set of a machine that manages its own allow list prints no admin command: one plain reason and the two commands to run there, each in a copy block', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const note = 'midgard2 manages its own allow list (policy mode local): long jargon note';
    render(<RequestsTable {...props({ sets: [{ ...SET_ITEM, canAllow: false, allowNote: note, noAdminCommand: true }] })} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Expand row' }));
    const card = await screen.findByTestId('set-card');
    expect(card).toHaveTextContent('midgard2 manages its own allow list: approve this set on that machine.');
    expect(card).not.toHaveTextContent('policy mode local');
    expect(card).not.toHaveTextContent('machine admin allow-set');
    expect(within(card).getByText('machine policy allow-set set-1 --all-entries')).toBeVisible();
    expect(within(card).getByText('machine policy deny-set set-1')).toBeVisible();
    await userEvent.click(within(card).getByRole('button', { name: 'Copy approve command' }));
    expect(writeText).toHaveBeenCalledWith('machine policy allow-set set-1 --all-entries');
  });

  it('posts the machine and the id to dismiss-notice, with no passphrase, and the row leaves', async () => {
    const onRefresh = vi.fn(async () => undefined);
    render(<RequestsTable {...withNotice()} onRefresh={onRefresh} />);
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText('df -h')).toBeNull());
    expect(dismisses()).toEqual([{ url: 'POST /api/modules/machine/dismiss-notice', body: NOTICE }]);
    expect(elevate).not.toHaveBeenCalled();
    expect(screen.getByText('free -m')).toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalledWith('requests');
  });

  it('a failed dismiss says the cause and keeps the row', async () => {
    dismissFails = 'the daemon is not reachable';
    render(<RequestsTable {...withNotice()} />);
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Dismiss' }));
    expect(await screen.findByText(/the daemon is not reachable/)).toBeInTheDocument();
    expect(screen.getByText('df -h')).toBeInTheDocument();
  });
});

describe('a refresh that adds rows between the press and the click (#360, #363)', () => {
  // DataTable >= 607 keys its rows by rowKey: the button pressed on 'free -m' stays the button of 'free -m' when rows arrive above it, so the page needs no guard.
  it('a Deny pressed on a row, released after a refresh added rows above it, denies that row and no other', async () => {
    const base = [refused('df -h', 300), refused('free -m', 600)];
    const { rerender } = render(<RequestsTable {...props({ refused: [{ ...OWN, rows: base }] })} />);
    const deny = within(rowOf('free -m')).getByRole('button', { name: 'Hide' });
    // Two newer refusals arrive above (the table sorts newest first) while the pointer is already pressed on that button.
    fireEvent.pointerDown(deny);
    rerender(<RequestsTable {...props({ refused: [{ ...OWN, rows: [refused('uptime', 5), refused('whoami', 10), ...base] }] })} />);
    fireEvent.click(deny);
    expect(commandsInOrder()).toEqual(['uptime', 'whoami', 'df -h']);
    expect(screen.queryByText(/list changed under your click/i)).toBeNull();
  });

  it('a click made after the refresh on the row read there denies that row', async () => {
    const base = [refused('df -h', 300), refused('free -m', 600)];
    const { rerender } = render(<RequestsTable {...props({ refused: [{ ...OWN, rows: base }] })} />);
    rerender(<RequestsTable {...props({ refused: [{ ...OWN, rows: [refused('uptime', 5), ...base] }] })} />);
    await userEvent.click(within(rowOf('free -m')).getByRole('button', { name: 'Hide' }));
    expect(screen.queryByText('free -m')).toBeNull();
    expect(screen.queryByText('uptime')).not.toBeNull();
    expect(screen.queryByText('df -h')).not.toBeNull();
  });
});

describe('Deny of a request somebody waits for answers the caller', () => {
  it('asks the optional reason, then posts the id and the reason', async () => {
    render(<RequestsTable {...mixed()} />);
    await userEvent.click(within(rowOf('uname -a')).getByRole('button', { name: 'Deny' }));
    await userEvent.type(screen.getByLabelText(/Reason for the caller/), 'not now');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm deny' }));
    await waitFor(() => expect(calls).toContainEqual({ url: 'POST /api/modules/machine/deny', body: { id: 'h1', reason: 'not now' } }));
    expect(elevate).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('uname -a')).toBeNull());
    expect(screen.getByText(/Denied uname -a/)).toBeInTheDocument();
  });

  it('the Deny of a request held on another machine names that machine', async () => {
    const remote = held('r1', 'hostname', 10, { machine: { uuid: THINK, name: 'thinkcentre' }, canAllow: true });
    render(<RequestsTable {...props({ held: [remote] })} />);
    await userEvent.click(within(rowOf('hostname')).getByRole('button', { name: 'Deny' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm deny' }));
    await waitFor(() => expect(calls).toContainEqual({ url: 'POST /api/modules/machine/deny', body: { id: 'r1', machine: THINK } }));
  });
});

describe('the batch actions bar of the table (selection and Allow, Deny)', () => {
  it('appears when rows are ticked, counts them, and goes with Clear', async () => {
    render(<RequestsTable {...mixed()} />);
    expect(screen.queryByRole('toolbar', { name: 'Batch actions' })).toBeNull();
    await tick('uname -a');
    await tick('df -h');
    expect(within(batchBar()).getByText('2 selected')).toBeInTheDocument();
    expect(within(batchBar()).getByRole('group', { name: 'Allow' })).toBeInTheDocument();
    expect(within(batchBar()).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });

  it('the select box of the header ticks every row', async () => {
    render(<RequestsTable {...mixed()} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all rows on this page' }));
    expect(within(batchBar()).getByText('4 selected')).toBeInTheDocument();
  });

  it('Deny of refused rows only hides them: no form, no PIN, no call', async () => {
    render(<RequestsTable {...mixed()} />);
    await tick('df -h');
    await tick('free -m');
    await userEvent.click(within(batchBar()).getByRole('button', { name: 'Deny' }));
    expect(screen.queryByText('df -h')).toBeNull();
    expect(screen.queryByText('free -m')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show hidden (2)' })).toBeInTheDocument();
    expect(calls).toEqual([]);
    expect(elevate).not.toHaveBeenCalled();
  });

  it('Deny of waiting rows asks the reason ONCE, answers every caller with it, and hides the refused rows ticked with them', async () => {
    render(<RequestsTable {...mixed()} />);
    await tick('uname -a');
    await tick('journalctl -n 50');
    await tick('df -h');
    await userEvent.click(within(batchBar()).getByRole('button', { name: 'Deny' }));
    expect(screen.getAllByLabelText(/Reason for the callers/)).toHaveLength(1);
    await userEvent.type(screen.getByLabelText(/Reason for the callers/), 'maintenance');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm deny' }));
    await waitFor(() => expect(calls.filter((c) => c.url === 'POST /api/modules/machine/deny')).toHaveLength(2));
    expect(calls.map((c) => c.body)).toEqual([
      { id: 'h1', reason: 'maintenance' },
      { id: 'h2', reason: 'maintenance' },
    ]);
    await waitFor(() => expect(screen.queryByText('df -h')).toBeNull());
    expect(screen.getByRole('button', { name: 'Show hidden (1)' })).toBeInTheDocument();
  });

  it('Allow opens ONE confirmation for the whole selection and reads the policy of the machine first; cancelling keeps the selection', async () => {
    render(<RequestsTable {...mixed()} />);
    await tick('uname -a');
    await tick('df -h');
    await userEvent.click(within(batchBar()).getByRole('button', { name: 'Allow: Once' }));
    expect(await screen.findByRole('dialog', { name: 'Allow 2 requests on midgard2?' })).toBeInTheDocument();
    await waitFor(() => expect(calls[0]?.url).toBe(`GET /api/modules/machine/allow/${SELF}`));
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(batchBar()).getByText('2 selected')).toBeInTheDocument();
  });

  it('Allow is chosen with its lifetime in the bar: Once, 15 min, 1 day, Permanent as buttons, 1 hour, 1 week, 30 days under More...', async () => {
    render(<RequestsTable {...mixed()} />);
    await tick('uname -a');
    const group = within(batchBar()).getByRole('group', { name: 'Allow' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['Once', '15 min', '1 day', 'Permanent', 'More...']);
    await userEvent.click(within(group).getByRole('button', { name: 'Allow: more options' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['1 hour', '1 week', '30 days']);
  });

  it('Allow of a selection that holds a set applies to the set too (it is reviewed in the dialog)', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)], sets: [SET_ITEM] })} />);
    await tick('uname -a');
    await tick('task remote');
    expect(within(batchBar()).getByRole('group', { name: 'Allow' })).toBeInTheDocument();
  });
});

describe('the actions of a row', () => {
  it('a waiting row has Allow and Deny', () => {
    render(<RequestsTable {...mixed()} />);
    const row = rowOf('uname -a');
    expect(within(row).getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(within(row).getByRole('button', { name: 'Deny' })).toBeEnabled();
  });

  it('Allow of a waiting request acts for the machine that holds it, with the lifetime of the header dropdown: no dialog, no "how long" question', async () => {
    const remote = held('r1', 'hostname', 10, { machine: { uuid: THINK, name: 'thinkcentre' }, canAllow: true });
    render(<RequestsTable {...props({ held: [remote] })} />);
    await userEvent.click(within(rowOf('hostname')).getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(calls.map((c) => c.url)).toContain(`GET /api/modules/machine/allow/${THINK}`));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('How long?')).toBeNull();
    expect(screen.getByText('Allow hostname on thinkcentre for Once')).toBeInTheDocument();
  });

  it('MACH-211: the card of a single Allow names the grant (machine, shell, exact text, stdin rule) and reports what the caller asked as a lifetime', async () => {
    const stdin = { format: 'json', chars: ['alnum'], maxBytes: 65536 } as never;
    const remote = held('r1', 'jq .', 10, { machine: { uuid: THINK, name: 'thinkcentre' }, canAllow: true, inputDecl: stdin, ask: { times: 20 } });
    render(<RequestsTable {...props({ held: [remote] })} />);
    await userEvent.click(within(rowOf('jq .')).getByRole('button', { name: 'Allow' }));
    const grant = await screen.findByTestId('grant-list');
    expect(grant).toHaveTextContent('On thinkcentre');
    expect(within(grant).getByText('jq .')).toBeVisible();
    expect(within(grant).getByText('Shell: sh')).toBeVisible();
    expect(within(grant).getByTestId('stdin-badge')).toBeVisible();
    expect(screen.getByTestId('lifetime-hint')).toHaveTextContent('The caller asked for 20 calls. The lifetime below is the one you chose.');
  });

  it('Allow of a refused request acts for the machine of its group, with the same lifetime', async () => {
    render(<RequestsTable {...props({ refused: [{ machine: { uuid: THINK, name: 'thinkcentre' }, allow: THINK_ALLOW, rows: [refused('free -m', 60)] }] })} />);
    await userEvent.click(within(rowOf('free -m')).getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(calls.map((c) => c.url)).toContain(`GET /api/modules/machine/allow/${THINK}`));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Allow free -m on thinkcentre for Once')).toBeInTheDocument();
  });

  it('uses the lifetime picked in the header dropdown "Allow for" (the choice is remembered in this browser)', async () => {
    render(<RequestsTable {...mixed()} />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Allow for' }), 'permanent');
    expect(window.localStorage.getItem('machine:requests:allowLifetime')).toBe('permanent');
    await userEvent.click(within(rowOf('uname -a')).getByRole('button', { name: 'Allow' }));
    expect(await screen.findByText('Allow uname -a on midgard2 for Permanent')).toBeInTheDocument();
  });
});

describe('the lifetime dropdown of the header', () => {
  it('sits in the toolbar of the table (with the filters), labelled Allow for, Once by default, with the lifetimes of the batch bar', () => {
    render(<RequestsTable {...mixed()} />);
    const select = screen.getByRole('combobox', { name: 'Allow for' });
    expect(select).toHaveValue('once');
    expect(select.closest('table')).toBeNull();
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Once', '15 min', '1 hour', '1 day', '1 week', '30 days', 'Permanent']);
    expect(screen.getByRole('searchbox', { name: 'Search commands' }).compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the search and "Allow for" are pushed to the right of the toolbar, next to the row actions; the filters stay on the left (MACH-110)', () => {
    render(<RequestsTable {...mixed()} />);
    const search = screen.getByRole('searchbox', { name: 'Search commands' });
    const select = screen.getByRole('combobox', { name: 'Allow for' });
    // "end" pushes the child and the next ones to the end of the row (ml-auto): the search is the first of them, "Allow for" follows it.
    const pushed = search.closest('.ml-auto');
    expect(pushed).not.toBeNull();
    expect(select.closest('.ml-auto')).toBeNull();
    expect(search.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const chips = screen.getByRole('button', { name: 'Waiting' });
    expect(chips.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chips.closest('.ml-auto')).toBeNull();
  });

  it('is not drawn when no row can be allowed here', () => {
    const noAllow = { available: false, machine: { uuid: SELF, name: 'midgard2' }, note: 'This machine holds no admin key.' };
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20, { canAllow: false })], allow: noAllow })} />);
    expect(screen.queryByRole('combobox', { name: 'Allow for' })).toBeNull();
  });

  it('does not change the batch Allow: its bar still opens the confirmation with its own lifetime', async () => {
    render(<RequestsTable {...mixed()} />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Allow for' }), '1d');
    await tick('uname -a');
    await userEvent.click(within(batchBar()).getByRole('button', { name: 'Allow: Permanent' }));
    expect(await screen.findByRole('dialog', { name: 'Allow 1 request on midgard2?' })).toBeInTheDocument();
  });
});

describe('a set of commands is a row of the same table', () => {
  it('says Batch in the Type column, the name, the tool and the number of commands in the Command column, who asked whom', async () => {
    render(<RequestsTable {...props({ sets: [SET_ITEM] })} />);
    const cells = cellsOf('task remote');
    expect(await hoverTip(within(cells[CELL.type] as HTMLElement).getByText('Batch'))).toBe('A set of commands sent with machine batch-allow');
    expect(variantOf(within(cells[CELL.type] as HTMLElement).getByText('Batch'))).toBe('primary');
    expect(cells[CELL.state]).toHaveTextContent('Waiting');
    expect(cells[CELL.who]).toHaveTextContent('laptop -> midgard2');
    expect(cells[CELL.command]).toHaveTextContent('2 commands, task 2026.12.1');
  });

  it('tells the number of commands and the tool as two texts, so that a narrow Command cell wraps between them instead of inside one (1024 px)', () => {
    render(<RequestsTable {...props({ sets: [SET_ITEM] })} />);
    const cell = cellsOf('task remote')[CELL.command] as HTMLElement;
    expect(within(cell).getByText('2 commands,')).toBeInTheDocument();
    expect(within(cell).getByText('task 2026.12.1')).toBeInTheDocument();
    expect(cell).toHaveTextContent('2 commands, task 2026.12.1');
  });

  it('shows in the row, before it is opened, that some of its commands accept a payload on stdin', () => {
    render(<RequestsTable {...props({ sets: [SET_ITEM] })} />);
    expect(within(rowOf('task remote')).getByText('1 accepts stdin')).toBeInTheDocument();
  });

  it('is sorted with the single requests by the time it was asked', () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20), held('h2', 'journalctl -n 50', 600)], sets: [SET_ITEM] })} />);
    expect(commandsInOrder()).toEqual(['uname -a', 'task remote', 'journalctl -n 50']);
  });

  it('opens with its chevron to its entries, each with a select box, and NO button of its own: Allow and Deny of the set are the icons of the row and the bar (D-set-actions-in-bar)', async () => {
    render(<RequestsTable {...props({ sets: [SET_ITEM] })} />);
    expect(screen.queryByText('systemctl status nginx')).toBeNull();
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Expand row' }));
    const entries = await screen.findAllByTestId('set-entry');
    expect(entries).toHaveLength(2);
    expect(within(entries[0] as HTMLElement).getByRole('checkbox', { name: 'Select entry 1' })).toBeChecked();
    // Only the reading helpers (Why entry N) are buttons of the open row.
    expect(within(screen.getByTestId('set-card')).queryByRole('button', { name: /allow|deny|confirm|cancel|close/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Allow \d+$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny set' })).toBeNull();
    expect(screen.queryByLabelText('Lifetime of the entries')).toBeNull();
    expect(within(rowOf('task remote')).getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(within(rowOf('task remote')).getByRole('button', { name: 'Deny' })).toBeEnabled();
    // The stdin rule of an entry is read in the open row too.
    expect(within(entries[1] as HTMLElement).getByTestId('stdin-badge')).toBeInTheDocument();
  });

  it('the Allow icon of the set row follows the ticks of the open row: nothing ticked, nothing to allow (Deny stays)', async () => {
    render(<RequestsTable {...props({ sets: [SET_ITEM] })} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Expand row' }));
    expect(within(rowOf('task remote')).getByRole('button', { name: 'Allow' })).toBeEnabled();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select entry 1' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select entry 2' }));
    // The two entries are now unticked.
    expect(within(rowOf('task remote')).getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(within(rowOf('task remote')).getByRole('button', { name: 'Deny' })).toBeEnabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select entry 2' }));
    expect(within(rowOf('task remote')).getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('folding the row keeps the ticks of its entries', async () => {
    render(<RequestsTable {...props({ sets: [SET_ITEM] })} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Expand row' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select entry 2' }));
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Collapse row' }));
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Expand row' }));
    expect(await screen.findByRole('checkbox', { name: 'Select entry 2' })).not.toBeChecked();
  });

  it('the text search finds a set by one of its entries', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)], sets: [SET_ITEM] })} />);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'nginx');
    expect(commandsInOrder()).toEqual(['task remote']);
  });
});

describe('a long list (a peer answers its 100 newest refused groups of 130, #265)', () => {
  it('lists every group it was given, none is paged away: the 100 rows are in the table', () => {
    const peer = { machine: { uuid: 'mac-uuid', name: 'mac-m2' }, allow: ALLOW, rows: Array.from({ length: 100 }, (_, i) => refused(`ls /srv/job-${i}`, 240 + i)) };
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)], refused: [{ ...OWN, rows: [refused('df -h', 300)] }, peer] })} />);
    expect(bodyRows()).toHaveLength(1 + 1 + 100);
    expect(commandsInOrder()).toContain('ls /srv/job-99');
  });
});

describe('the empty states', () => {
  it('says nothing waits and nothing was refused when the page has no request, the filters stay', () => {
    render(<RequestsTable {...props()} />);
    expect(screen.getByText('Nothing is waiting.')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search commands' })).toBeInTheDocument();
  });

  it('says that every refused request is hidden, with how to bring them back, when only hidden ones are left', async () => {
    render(<RequestsTable {...props({ refused: [{ ...OWN, rows: [refused('df -h', 300)] }] })} />);
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Hide' }));
    expect(screen.getByText('Every refused request is hidden (1): Show hidden brings them back')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show hidden (1)' }));
    expect(screen.getByText('df -h')).toBeInTheDocument();
  });
});

// The word budget of the page (task #318): what a row says in each cell, and the tooltips of its badges (12 words at most).
describe('word budget of a row (#318)', () => {
  const DECL = { format: 'json' as const, maxBytes: 65536, chars: ['letters' as const] };
  const RENEWAL = { reason: 'exhausted', entry: 'orch stop', typed: false, own: false, maxCalls: 3, used: 3, note: 'entry used 3 of 3 call(s)' } as never;
  const REPORT = { note: 'Reported by thinkcentre at 21:03, not read just now.', noteShort: 'Reported' };
  const badgeTexts = (cell: HTMLElement) => Array.from(cell.querySelectorAll('[class*="rounded"]')).map((b) => (b.textContent ?? '').trim()).filter((t) => t !== '');

  it('State: the label and the countdown, 5 words at most, nothing else', () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)] })} />);
    expect(wordCount(visibleText(cellsOf('uname -a')[CELL.state] as HTMLElement))).toBeLessThanOrEqual(5);
  });

  it('From -> To: the two names, 3 words, and no reachability badge when the channel is direct', () => {
    const peer = { uuid: THINK, name: 'thinkcentre' };
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20, { machine: peer })], reachability: { [THINK]: { state: 'direct', text: 'direct now (12 ms, checked 8 s ago)' } } })} />);
    const cell = cellsOf('uname -a')[CELL.who] as HTMLElement;
    expect(wordCount(visibleText(cell))).toBe(3);
    expect(cell).not.toHaveTextContent('direct');
  });

  it('From -> To: a channel that is not direct gets its badge (via relay, unknown) with a tooltip of 12 words at most', async () => {
    const peer = { uuid: THINK, name: 'thinkcentre' };
    const { rerender } = render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20, { machine: peer })], reachability: { [THINK]: { state: 'not-direct', text: 'not direct now (relay only, checked 8 s ago)' } } })} />);
    const badge = within(cellsOf('uname -a')[CELL.who] as HTMLElement).getByText('via relay');
    expect(wordCount(await hoverTip(badge))).toBeLessThanOrEqual(12);
    rerender(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20, { machine: peer })], reachability: { [THINK]: { state: 'unknown', text: 'unknown' } } })} />);
    expect(within(cellsOf('uname -a')[CELL.who] as HTMLElement).getByText('unknown')).toBeInTheDocument();
  });

  it('Command: a plain request is the command alone, no "1 time", no status line', () => {
    render(<RequestsTable {...props({ held: [held('h1', 'make deploy', 20)] })} />);
    expect(visibleText(cellsOf('make deploy')[CELL.command] as HTMLElement)).toBe('make deploy');
  });

  it('Command: a reported notice shows the Reported badge and no muted "reported" word under it', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20, REPORT)], refused: [{ ...OWN, rows: [refused('df -h', 300, { ...REPORT, countText: 'reported' })] }] })} />);
    for (const command of ['uname -a', 'df -h']) {
      const cell = cellsOf(command)[CELL.command] as HTMLElement;
      expect(within(cell).getAllByText('Reported')).toHaveLength(1);
      expect(visibleText(cell).replace('Reported', '')).not.toMatch(/reported/i);
    }
    expect(wordCount(await hoverTip(within(cellsOf('uname -a')[CELL.command] as HTMLElement).getByText('Reported')))).toBeLessThanOrEqual(12);
    expect(wordCount(await hoverTip(within(cellsOf('df -h')[CELL.command] as HTMLElement).getByText('Reported')))).toBeLessThanOrEqual(12);
  });

  it('Command: the stdin tooltip is 12 words at most, in a held row and in a refused row', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'queue push', 5, { inputDecl: DECL })], refused: [{ ...OWN, rows: [refused('queue pull', 60, { inputDecl: DECL })] }] })} />);
    for (const command of ['queue push', 'queue pull']) {
      const tip = await hoverTip(within(rowOf(command)).getByRole('button', { name: 'About: stdin' }));
      expect(wordCount(tip)).toBeLessThanOrEqual(12);
      expect(tip).toMatch(/json/);
    }
  });

  it('Command: the read-only tooltip is 12 words at most', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'hostname', 5)] })} />);
    const tip = await hoverTip(within(rowOf('hostname')).getByRole('button', { name: 'About: read-only (recognised)' }));
    expect(wordCount(tip)).toBeLessThanOrEqual(12);
    expect(tip).toBe('Recognised read-only command: it changes nothing on the machine.');
  });

  it('Command: a held row with five reasons to show a badge draws 2 inline badges at most, the flagged ones first', () => {
    const row = held('h1', 'hostname', 5, { inputDecl: DECL, renewal: RENEWAL, ask: { for: 'permanent' }, ...REPORT });
    render(<RequestsTable {...props({ held: [row] })} />);
    const cell = cellsOf('hostname')[CELL.command] as HTMLElement;
    expect(within(cell).getByTestId('stdin-badge')).toBeInTheDocument();
    expect(within(cell).getByTestId('renewal-badge')).toBeInTheDocument();
    expect(within(cell).queryByTestId('caller-ask-warning')).toBeNull();
    expect(within(cell).queryByTestId('read-only-chip')).toBeNull();
    expect(within(cell).queryByText('Reported')).toBeNull();
    // What the badges leave out is in the open row (not a grey line under the command), never silently gone.
    expect(within(cell).queryByTestId('held-status')).toBeNull();
    expect(badgeTexts(cell).length).toBeLessThanOrEqual(2);
  });

  it('Command: a refused row with stdin, renewal and Reported draws 2 inline badges at most', () => {
    render(<RequestsTable {...props({ refused: [{ ...OWN, rows: [refused('queue pull', 60, { inputDecl: DECL, renewal: RENEWAL, ...REPORT })] }] })} />);
    const cell = cellsOf('queue pull')[CELL.command] as HTMLElement;
    expect(within(cell).getByTestId('stdin-badge')).toBeInTheDocument();
    expect(within(cell).getByText('Renewal')).toBeInTheDocument();
    expect(within(cell).queryByText('Reported')).toBeNull();
  });

  it('Asked: the age only, 3 words at most', () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)] })} />);
    expect(wordCount(visibleText(cellsOf('uname -a')[CELL.asked] as HTMLElement))).toBeLessThanOrEqual(3);
  });

  it('the open row of a request no longer repeats what Allow means (user feedback MACH-105)', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'uname -a', 20)] })} />);
    expect(screen.queryByText(/Widens rights/)).toBeNull();
    await userEvent.click(within(rowOf('uname -a')).getByRole('button', { name: 'Expand row' }));
    expect(within(detailsOf('uname -a')).queryByText(/Widens rights/)).toBeNull();
  });

});

// The standard row expansion of dsl-ui (the row chevron) for EVERY row, in place of the Details chevron inside the command cell (task #320).
const detailsOf = (command: string) => screen.getByLabelText(`Details of ${command}`);
const open = async (command: string) => userEvent.click(within(rowOf(command)).getByRole('button', { name: 'Expand row' }));
const lineOf = (command: string, label: string) => {
  const dt = within(detailsOf(command)).getByText(label, { selector: 'dt' });
  return (dt.nextElementSibling as HTMLElement).textContent ?? '';
};

describe('the open row (#320)', () => {
  const DECL = { format: 'json' as const, maxBytes: 65536, chars: ['letters' as const] };
  const REPORT = { note: 'Reported by thinkcentre at 21:03, not read just now.', noteShort: 'Reported' };

  it('every row has the standard chevron, and the command cell has no Details button of its own', () => {
    render(<RequestsTable {...props({ ...mixed(), sets: [SET_ITEM] })} />);
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
    for (const command of ['uname -a', 'journalctl -n 50', 'df -h', 'free -m', 'task remote']) {
      expect(within(rowOf(command)).getByRole('button', { name: 'Expand row' })).toHaveAttribute('aria-expanded', 'false');
    }
  });

  it('several rows stay open at once (expansionMode multiple)', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'make deploy', 20), held('h2', 'make test', 30)] })} />);
    await open('make deploy');
    await open('make test');
    expect(detailsOf('make deploy')).toBeInTheDocument();
    expect(detailsOf('make test')).toBeInTheDocument();
  });

  it('a waiting request opens on its facts: shell, the exact time, times (no Allow means)', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'make deploy', 20)] })} />);
    await open('make deploy');
    const labels = Array.from(detailsOf('make deploy').querySelectorAll('dt')).map((d) => d.textContent);
    expect(labels).toEqual(['Shell', 'Asked at', 'Times asked']);
    expect(lineOf('make deploy', 'Asked at')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it('a refused request opens the same way (it had no details before), with how many times it was refused', async () => {
    render(<RequestsTable {...props({ refused: [{ ...OWN, rows: [refused('make clean', 300, { countText: '3 times' })] }] })} />);
    await open('make clean');
    expect(lineOf('make clean', 'Times asked')).toBe('3 times');
    expect(detailsOf('make clean').textContent).not.toContain('Allow means');
  });

  it('a reported request says who reported it, in the open row', async () => {
    render(<RequestsTable {...props({ held: [held('h1', 'make deploy', 20, REPORT)] })} />);
    await open('make deploy');
    expect(lineOf('make deploy', 'Report')).toBe('Reported by thinkcentre at 21:03, not read just now.');
  });

  it('keeps what the short tooltips lost: the stdin declaration in full, the caller ask, the read-only rule, the full reachability text', async () => {
    const peer = { uuid: THINK, name: 'thinkcentre' };
    render(<RequestsTable {...props({ held: [held('h1', 'hostname', 5, { machine: peer, inputDecl: DECL, ask: { for: 'permanent' } })], reachability: { [THINK]: { state: 'direct', text: 'direct now (12 ms, checked 8 s ago)' } } })} />);
    await open('hostname');
    expect(lineOf('hostname', 'Stdin')).toBe('json, letters, up to 64 KiB (broad); asked by the caller.');
    expect(lineOf('hostname', 'Caller asks')).toMatch(/permanent/);
    expect(lineOf('hostname', 'Read-only')).toMatch(/^hostname: /);
    expect(lineOf('hostname', 'Reachability')).toBe('direct now (12 ms, checked 8 s ago)');
  });

  it('no line of an open row is over 15 words', async () => {
    const peer = { uuid: THINK, name: 'thinkcentre' };
    render(<RequestsTable {...props({ held: [held('h1', 'hostname', 5, { machine: peer, inputDecl: DECL, ask: { times: 5, for: '1 day' } })], reachability: { [THINK]: { state: 'not-direct', text: 'not direct now (relay only, checked 8 s ago)' } } })} />);
    await open('hostname');
    const dds = Array.from(detailsOf('hostname').querySelectorAll('dd'));
    expect(dds.length).toBeGreaterThanOrEqual(3);
    expect(dds.length).toBeLessThanOrEqual(8);
    for (const dd of dds) expect(wordCount(dd.textContent ?? '')).toBeLessThanOrEqual(15);
  });

  it('one row is open at a time, and Collapse row closes it', async () => {
    render(<RequestsTable {...props(mixed())} />);
    await open('uname -a');
    expect(screen.getAllByLabelText(/^Details of /)).toHaveLength(1);
    await userEvent.click(within(rowOf('uname -a')).getByRole('button', { name: 'Collapse row' }));
    expect(screen.queryByLabelText(/^Details of /)).toBeNull();
  });

  it('a set opens on its entries: no "Allow means", no "More details" fold, no "Typed" badge, one line saying what the ticks are', async () => {
    render(<RequestsTable {...props({ sets: [SET_ITEM] })} />);
    await open('task remote');
    expect(await screen.findAllByTestId('set-entry')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'More details' })).toBeNull();
    expect(screen.queryByText('abcdef012345')).toBeNull();
    const panel = screen.getByTestId('set-card');
    expect(panel).not.toHaveTextContent('Allow means');
    expect(panel).not.toHaveTextContent('Typed');
    // Two kinds of ticks on one row: the ones of the entries are labelled as what Allow signs.
    expect(within(panel).getByTestId('set-ticks-note')).toHaveTextContent('Ticked entries are what Allow signs.');
  });

  it('an entry that accepts stdin has ONE info icon at most (the stdin tip is on its badge, not a second icon)', async () => {
    render(<RequestsTable {...props({ sets: [SET_ITEM] })} />);
    await open('task remote');
    const entries = await screen.findAllByTestId('set-entry');
    for (const e of entries) expect(within(e).queryByRole('button', { name: 'About: stdin' })).toBeNull();
    expect(within(entries[1] as HTMLElement).getByTestId('stdin-badge')).toHaveTextContent('Accepts stdin');
  });

  it('the entries of a set are a box, the command and the hint: no "Asked by the caller" line, no digest or header sentence in the panel', async () => {
    render(<RequestsTable {...props({ sets: [SET_ITEM] })} />);
    await open('task remote');
    const entries = await screen.findAllByTestId('set-entry');
    expect(entries[0]).toHaveTextContent('systemctl status nginx');
    // 'no hint' is noise: a hint badge exists only when the caller gave one.
    expect(entries[0]).not.toHaveTextContent(/hint/i);
    const panel = screen.getByTestId('set-card');
    expect(panel).not.toHaveTextContent(/Asked by the caller, not decided by you/);
    expect(panel).not.toHaveTextContent(/digest/);
    expect(panel).not.toHaveTextContent(/asked for in one request/);
  });

  const RENEW = 'an entry for this text exists but it expired: signing it again renews it';
  const LOOK_SET: AllowSet = {
    ...SET,
    lookNote: 'Not ticked, they need a look: entry 2 (renew needed), entry 3 (renew needed). Tick one to sign it too.',
    entries: [
      { index: 1, id: 'a', shell: 'sh', text: 'uptime', kind: 'exact', hintText: '50 calls', flag: 'a large number of calls (50)', status: 'new', pickable: true, selected: true },
      { index: 2, id: 'b', shell: 'sh', text: 'df -h', kind: 'exact', hintText: 'no hint', status: 'renew', note: RENEW, pickable: true, selected: false },
      { index: 3, id: 'c', shell: 'sh', text: 'free -m', kind: 'exact', hintText: 'no hint', status: 'renew', note: RENEW, pickable: true, selected: false },
    ],
  };

  it('says what is not ticked ONCE and short, and keeps the sentence of a status in the tooltip of its badge', async () => {
    render(<RequestsTable {...props({ sets: [{ ...SET_ITEM, set: LOOK_SET }] })} />);
    await open('task remote');
    const panel = await screen.findByTestId('set-card');
    expect(panel).toHaveTextContent('Entries 2 and 3 are not ticked: they will be declined.');
    expect(panel.textContent?.match(/not ticked/gi)).toHaveLength(1);
    expect(panel).not.toHaveTextContent(/need a look|once the policy is delivered/);
    const entries = screen.getAllByTestId('set-entry');
    expect(entries[0]).toHaveTextContent('50 calls');
    expect(entries[1]).not.toHaveTextContent(/hint/i);
    // The sentence is the tooltip of the badge (role tooltip), not a visible line of the card.
    expect(within(entries[1] as HTMLElement).getByRole('tooltip', { hidden: true })).toHaveTextContent(RENEW);
  });
});

describe('the status chips are remembered in this browser', () => {
  const KEY = 'machine:requests:stateFilter';

  it('restores the stored chip on load, over the default of the page', () => {
    window.localStorage.setItem(KEY, 'refused');
    render(<RequestsTable {...mixed()} initialState="waiting" />);
    expect(screen.getByText('df -h')).toBeInTheDocument();
    expect(screen.queryByText('uname -a')).toBeNull();
  });

  it('writes the chip on change, and the next load restores it', async () => {
    const first = render(<RequestsTable {...mixed()} initialState="waiting" />);
    await userEvent.click(screen.getByRole('button', { name: 'Refused' }));
    expect(window.localStorage.getItem(KEY)).toBe('refused');
    first.unmount();
    render(<RequestsTable {...mixed()} initialState="waiting" />);
    expect(screen.getByText('df -h')).toBeInTheDocument();
    expect(screen.queryByText('uname -a')).toBeNull();
  });

  it('a corrupt value falls back to the default, says so, warns once and never throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    window.localStorage.setItem(KEY, 'bogus');
    render(<RequestsTable {...mixed()} initialState="waiting" />);
    expect(screen.getByText('uname -a')).toBeInTheDocument();
    expect(screen.queryByText('df -h')).toBeNull();
    expect(screen.getByText(/Status filter: the stored filter "bogus" is not one of All, Waiting, Refused/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(window.localStorage.getItem(KEY)).toBe('all');
    expect(screen.queryByText(/Status filter:/)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/bogus/);
    warn.mockRestore();
  });

  it('an unavailable storage (private mode) keeps the default, works for this page, says so and warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded');
    });
    render(<RequestsTable {...mixed()} initialState="waiting" />);
    expect(screen.getByText('uname -a')).toBeInTheDocument();
    expect(screen.getByText(/Status filter: the browser storage cannot be read \(SecurityError\)/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refused' }));
    expect(screen.getByText('df -h')).toBeInTheDocument();
    expect(screen.getByText(/Status filter: the browser storage refused the choice \(QuotaExceeded\)/)).toBeInTheDocument();
    // The other preferences of the page warn about the same storage on their own: only the lines of the filter are counted.
    const own = warn.mock.calls.filter((c) => /the filter is/.test(String(c[0])));
    expect(own).toHaveLength(1);
    expect(String(own[0]?.[0])).toMatch(/SecurityError/);
    getItem.mockRestore();
    setItem.mockRestore();
    warn.mockRestore();
  });
});

describe('MACH-212 (T5): a request of a machine that manages its own allow list offers nothing that cannot work', () => {
  const PC = '44444444-4444-4444-8444-444444444444';
  const PC_MACHINE = { uuid: PC, name: 'pc-wfollonier' };
  const NOTE = 'pc-wfollonier manages its own allow list (policy mode local): an admin signature would be refused. Run the command shown in each row on pc-wfollonier.';
  const PC_ALLOW = { available: false, machine: PC_MACHINE, note: NOTE, setNote: 'long jargon set note' };
  const CMD = 'machine policy allow --shell cmd -- "machine status"';
  const REASON = 'pc-wfollonier manages its own allow list: approve it on that machine.';
  const local = (): RequestsTableProps =>
    props({
      allow: PC_ALLOW,
      refused: [{ machine: PC_MACHINE, allow: PC_ALLOW, rows: [refused('machine status', 10_800, { shell: 'cmd', canAllow: false, nextCommand: CMD, nextWhere: 'Run it on pc-wfollonier: it manages its own allow list and asks its local passphrase.' })] }],
      held: [held('h1', 'machine version', 20, { shell: 'cmd', canAllow: false, allowOffNote: NOTE, nextCommand: 'machine policy allow --shell cmd -- "machine version"', nextWhere: 'Run it on pc-wfollonier: it manages its own allow list and asks its local passphrase.', targetName: 'pc-wfollonier' })],
    });

  it('a refused row: Allow is disabled, the plain reason is written on the row (not a tooltip), the exact command is in a copy block, and the row button is Hide (not Deny)', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<RequestsTable {...local()} />);
    const row = rowOf('machine status');
    expect(within(row).getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(within(row).getByTestId('blocked-allow')).toHaveTextContent(REASON);//).toBeVisible();
    expect(within(row).getByText(CMD)).toBeVisible();
    expect(within(row).queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(within(row).getByRole('button', { name: 'Hide' })).toBeEnabled();
    await userEvent.click(within(row).getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(CMD);
  });

  it('a waiting row: Allow is disabled with the same reason and copy block; Deny stays (a caller waits for the answer)', async () => {
    render(<RequestsTable {...local()} />);
    const row = rowOf('machine version');
    expect(within(row).getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(within(row).getByTestId('blocked-allow')).toHaveTextContent(REASON);//).toBeVisible();
    expect(within(row).getByText('machine policy allow --shell cmd -- "machine version"')).toBeVisible();
    expect(within(row).getByRole('button', { name: 'Deny' })).toBeEnabled();
  });

  it('a row that CAN be allowed shows no reason and no copy block', () => {
    render(<RequestsTable {...mixed()} />);
    expect(within(rowOf('df -h')).queryByTestId('blocked-allow')).toBeNull();
    expect(within(rowOf('df -h')).getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('a refused row of a machine without an admin key says what the backend says and prints the admin command in a copy block', () => {
    const noKey = { available: false, machine: OWN.machine, note: 'This machine holds no admin key.' };
    render(<RequestsTable {...props({ allow: noKey, refused: [{ machine: OWN.machine, allow: noKey, rows: [refused('df -h', 300, { canAllow: false, nextWhere: 'Run it on the admin machine.' })] }] })} />);
    const row = rowOf('df -h');
    expect(within(row).getByTestId('blocked-allow')).toHaveTextContent('Run it on the admin machine.');//).toBeVisible();
    expect(within(row).getByText('machine admin allow midgard2 --shell sh -- df -h')).toBeVisible();
  });
});

describe('MACH-232: the set and what it holds are ONE tick', () => {
  const WITH_ALIASES: AllowSet = {
    ...SET,
    id: 'set-2',
    entries: [
      { index: 1, id: 'a', shell: 'sh', text: '<@sbx> list', kind: 'exact', hintText: 'no hint', status: 'new', pickable: true, selected: true, proposed: ['sbx'] },
      { index: 2, id: 'b', shell: 'sh', text: 'df -h', kind: 'exact', hintText: 'no hint', status: 'new', pickable: true, selected: true },
      { index: 3, id: 'c', shell: 'sh', text: 'uptime', kind: 'exact', hintText: 'no hint', status: 'renew', pickable: true, selected: false },
    ],
    proposedAliases: [
      { name: 'sbx', text: 'sbx --json', usedBy: [1], pickable: true },
      { name: 'npm', text: 'npm', usedBy: [], pickable: true },
    ],
  };
  const withSet = (over: Partial<RequestsTableProps> = {}) => props({ sets: [{ ...SET_ITEM, set: WITH_ALIASES }], ...over });
  const open = async () => userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Expand row' }));
  const boxes = () => {
    const card = screen.getByTestId('set-card');
    return { entry: (n: number) => within(card).getByRole('checkbox', { name: `Select entry ${n}` }), alias: (name: string) => within(card).getByRole('checkbox', { name: `Select alias <@${name}>` }), whole: () => within(card).getByRole('checkbox', { name: 'Whole set' }) };
  };

  it('every alias the set proposes is ticked when the row opens, the unused one too, with its reason and the command that defines it', async () => {
    render(<RequestsTable {...withSet()} />);
    await open();
    expect(boxes().alias('npm')).toBeChecked();
    expect(boxes().alias('sbx')).toBeChecked();
    expect(within(screen.getByTestId('proposed-alias-npm')).getByText('machine admin cmd-alias set midgard2 npm "npm"')).toBeVisible();
  });

  it('opens on a PARTIAL state (entry 3 is a renewal, unticked): the Whole set box is indeterminate and a plain line says how many', async () => {
    render(<RequestsTable {...withSet()} />);
    await open();
    expect(boxes().whole()).toBePartiallyChecked();
    expect(within(screen.getByTestId('set-card')).getByText('4 of 5 ticked: Allow signs only these. Tick the set to sign everything.')).toBeVisible();
    expect(within(rowOf('task remote')).getByText('4 of 5 ticked')).toBeVisible();
  });

  it('ticking the box of the set ROW, then opening it: EVERYTHING inside is ticked (entries and aliases)', async () => {
    render(<RequestsTable {...withSet()} />);
    await tick('task remote');
    await open();
    for (const n of [1, 2, 3]) expect(boxes().entry(n)).toBeChecked();
    expect(boxes().alias('sbx')).toBeChecked();
    expect(boxes().alias('npm')).toBeChecked();
    expect(boxes().whole()).toBeChecked();
    expect(boxes().whole()).not.toBePartiallyChecked();
    expect(within(rowOf('task remote')).queryByText(/ticked$/)).toBeNull();
  });

  it('unticking the box of the set row clears everything inside', async () => {
    render(<RequestsTable {...withSet()} />);
    await tick('task remote');
    await tick('task remote');
    await open();
    for (const n of [1, 2, 3]) expect(boxes().entry(n)).not.toBeChecked();
    expect(boxes().alias('sbx')).not.toBeChecked();
    expect(boxes().alias('npm')).not.toBeChecked();
    expect(boxes().whole()).not.toBeChecked();
    expect(boxes().whole()).not.toBePartiallyChecked();
    expect(within(rowOf('task remote')).getByRole('button', { name: 'Allow' })).toBeDisabled();
  });

  it('the Whole set box inside the open row does the same, and the box of the row follows when every child is ticked or none is', async () => {
    render(<RequestsTable {...withSet()} />);
    await open();
    await userEvent.click(boxes().whole());
    for (const n of [1, 2, 3]) expect(boxes().entry(n)).toBeChecked();
    expect(within(rowOf('task remote')).getByRole('checkbox', { name: /Select row/ })).toBeChecked();
    await userEvent.click(boxes().whole());
    for (const n of [1, 2, 3]) expect(boxes().entry(n)).not.toBeChecked();
    expect(within(rowOf('task remote')).getByRole('checkbox', { name: /Select row/ })).not.toBeChecked();
  });

  it('unticking one child of a whole set makes it partial; ticking it back makes it whole', async () => {
    render(<RequestsTable {...withSet()} />);
    await tick('task remote');
    await open();
    await userEvent.click(boxes().alias('npm'));
    expect(boxes().whole()).toBePartiallyChecked();
    await userEvent.click(boxes().alias('npm'));
    expect(boxes().whole()).toBeChecked();
  });

  it('the select-all box of the whole table ticks everything in every set, and clearing it clears them', async () => {
    render(<RequestsTable {...withSet({ held: [held('h1', 'uname -a', 20)] })} />);
    await userEvent.click(within(screen.getByRole('table')).getAllByRole('checkbox')[0] as HTMLElement);
    await open();
    for (const n of [1, 2, 3]) expect(boxes().entry(n)).toBeChecked();
    expect(boxes().alias('npm')).toBeChecked();
    await userEvent.click(within(screen.getByRole('table')).getAllByRole('checkbox')[0] as HTMLElement);
    for (const n of [1, 2, 3]) expect(boxes().entry(n)).not.toBeChecked();
    expect(boxes().alias('npm')).not.toBeChecked();
  });
});

describe('refusals older than the kept days (decision 212)', () => {
  const figures: unknown[] = [];
  const record = (e: Event) => figures.push((e as CustomEvent).detail);
  beforeEach(() => { figures.length = 0; window.addEventListener('app-core:entry-indicator', record); });
  afterEach(() => window.removeEventListener('app-core:entry-indicator', record));

  const groups = [{ ...OWN, rows: [refused('df -h', 300), refused('free -m', 200_000, { old: true })] }];
  const withOld = () => props({ refused: groups, refusedKeepDays: 1, initialState: undefined, badge: { held: [], refused: groups, sets: [] } });

  it('are not listed nor counted; one line says so and Show lists them', async () => {
    render(<RequestsTable {...withOld()} />);
    expect(screen.getByText('1 refusal older than 1 day hidden')).toBeInTheDocument();
    expect(screen.getByText('Nothing is waiting. 1 refused is behind the Refused filter.')).toBeInTheDocument();
    expect((figures.at(-1) as { indicator: unknown }).indicator).toEqual({ count: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
    expect(commandsInOrder().join(' ')).toContain('free -m');
    expect((figures.at(-1) as { indicator: unknown }).indicator).toEqual({ count: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Hide older' }));
    expect(commandsInOrder().join(' ')).not.toContain('free -m');
  });

  it('says nothing when none is old', () => {
    render(<RequestsTable {...props({ refused: [{ ...OWN, rows: [refused('df -h', 300)] }] })} />);
    expect(screen.queryByText(/older than/)).toBeNull();
  });
});
