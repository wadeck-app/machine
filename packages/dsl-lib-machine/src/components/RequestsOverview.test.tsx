import { encryptAdminKey, generateSigningKeyPair, verifyRequestsList } from '@wadeck-app/machine-core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoticeData } from '../lib/noticeRows.js';
import { HeaderActionsHost } from '../testHeaderActions.js';
import { closeMachineFilter, machineFilterButton, openMachineFilter, toggleMachines } from '../testMachineFilter.js';
import { AdminKeyChip } from './AdminKeyChip.js';
import { RequestsOverview, type RequestsOverviewProps } from './RequestsOverview.js';
import { describedTip, hoverTip, visibleText } from '../testTooltip.js';

// The Requests page for ALL trusted machines: this machine's own requests come from the page, the others are loaded by the admin machine with a request
// signed in the browser. The app-core shell is a stub on globalThis; the module backend is a recording fake.

const PASSPHRASE = 'correct horse battery staple 7391';
const SELF = '22222222-2222-4222-8222-222222222222';
const LAPTOP = '33333333-3333-4333-8333-333333333333';
const THINK = '11111111-1111-4111-8111-111111111111';
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const hintedKeyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE, { hint: 'the street of my first school' }));
let keyFileText: string;

const MACHINES = [
  { uuid: SELF, name: 'midgard2', self: true },
  { uuid: THINK, name: 'thinkcentre' },
  { uuid: LAPTOP, name: 'laptop' },
];
const ALLOW = { available: true, machine: { uuid: SELF, name: 'midgard2' }, note: '' };
const OWN_HELD = [{ id: 'aaaa1111-0000-4000-8000-000000000000', peerText: 'laptop', peer: LAPTOP, shell: 'sh', command: 'ls', secondsLeft: 100, askedText: '5 s ago', countText: 'waiting now', nextCommand: 'machine admin allow midgard2 --shell sh -- ls', nextWhere: '' }];
const OWN_PENDING = [{ peerText: 'laptop', peer: LAPTOP, shell: 'sh', command: 'df -h', countText: '2 times', firstSeenText: '1 h ago', lastSeenText: '5 min ago', nextCommand: 'machine admin allow midgard2 --shell sh -- "df -h"', nextWhere: '' }];

const thinkPage = {
  machine: { uuid: THINK, name: 'thinkcentre' },
  policyMode: 'admin',
  allow: { available: true, machine: { uuid: THINK, name: 'thinkcentre' }, note: '' },
  count: 2,
  waiting: [{ id: 'bbbb2222-0000-4000-8000-000000000000', peerText: 'midgard2', peer: SELF, shell: 'cmd', command: 'hostname', secondsLeft: 540, askedText: '10 s ago', countText: 'waiting now', nextCommand: 'machine admin allow thinkcentre --shell cmd -- hostname', nextWhere: '' }],
  denyNote: 'x',
  pending: [{ peerText: 'midgard2', peer: SELF, shell: 'cmd', command: 'ver', countText: '1 time', firstSeenText: '1 h ago', lastSeenText: '1 h ago', nextCommand: 'machine admin allow thinkcentre --shell cmd -- ver', nextWhere: '' }],
  pendingTotal: 1,
  chainOk: true,
  chainText: '',
  notes: [],
};
const laptopPage = { ...thinkPage, machine: { uuid: LAPTOP, name: 'laptop' }, allow: { available: true, machine: { uuid: LAPTOP, name: 'laptop' }, note: '' }, count: 0, waiting: [], pending: [], pendingTotal: 0 };

interface Call { url: string; body: unknown }
let calls: Call[];
let elevate: ReturnType<typeof vi.fn>;
let remoteAnswer: (machine: string) => unknown;
let dismissError: string | undefined;
// A test that controls WHEN and HOW a peek answers (a promise it resolves itself); undefined keeps the refusal above.
let peekAnswer: ((machine: string) => Promise<unknown>) | undefined;

beforeEach(() => {
  peekAnswer = undefined;
  // The status chip is remembered in the browser storage: a chip clicked by a test must not reach the next one.
  window.localStorage.clear();
  calls = [];
  dismissError = undefined;
  keyFileText = keyFile;
  elevate = vi.fn(async () => undefined);
  remoteAnswer = (machine) => (machine === THINK ? thinkPage : laptopPage);
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    calls.push({ url, body });
    if (url === 'GET /api/modules/machine/admin-key') {
      return { file: keyFileText };
    }
    // D-requests-peek: in these tests no peer lists this machine as a notice recipient, so the unsigned peek is refused and the Unlock offers the signed list.
    if (url === 'POST /api/modules/machine/requests/peek') {
      if (peekAnswer !== undefined) {
        return peekAnswer((body as { machine: string }).machine);
      }
      throw new Error(`${(body as { machine: string }).machine === THINK ? 'thinkcentre' : 'laptop'} does not list you as a recipient of its request notices, so you may not read its requests without the admin key: add this machine with notify-to on the admin machine, or unlock the admin key to list them with a signed request`);
    }
    if (url === 'POST /api/modules/machine/requests/remote') {
      const answer = remoteAnswer((body as { machine: string }).machine);
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    }
    if (url === 'POST /api/modules/machine/dismiss-notice') {
      if (dismissError !== undefined) {
        throw new Error(dismissError);
      }
      return { ok: true, removed: 1 };
    }
    if (url.startsWith('GET /api/modules/machine/allow/')) {
      throw new Error('stop here: only the machine asked is under test');
    }
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate, fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  window.localStorage.clear();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const props = (over: Partial<RequestsOverviewProps> = {}): RequestsOverviewProps => ({ self: { uuid: SELF, name: 'midgard2' }, machines: MACHINES, held: OWN_HELD, pending: OWN_PENDING, allow: ALLOW, remote: { available: true, note: '' }, ...over });

// The ONE table of the page (layout B). The history fold draws a second table once opened, so the requests table is always the first.
const bodyRows = () => within(screen.getAllByRole('table')[0] as HTMLElement).getAllByRole('row').slice(1);
// The command of a row; the open row of the details has none.
const commandOf = (row: HTMLElement) => within(row).queryByTestId('command-text')?.textContent ?? '';
const rowOf = (command: string) => bodyRows().find((r) => commandOf(r) === command) as HTMLElement;
// The first read of the page ends (the peek is refused in these tests): the stored notices are held until then (MACH-136).
const readOnce = () => waitFor(() => expect(screen.getAllByText('Reported').length).toBeGreaterThan(0));
const rowCommands = () => bodyRows().map(commandOf);
// Waiting requests are shown first; the refused ones are behind the All chip.
const showAll = () => userEvent.click(screen.getByRole('button', { name: 'All' }));

async function load() {
  await userEvent.click(await screen.findByRole('button', { name: 'Unlock' }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and show' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 20_000 });
}

describe('the passphrase hint of the load dialog', () => {
  it('is shown before the passphrase is typed, and absent when the key has none', async () => {
    keyFileText = hintedKeyFile;
    const { unmount } = render(<RequestsOverview {...props()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('Hint: the street of my first school')).toBeInTheDocument();
    unmount();
    keyFileText = keyFile;
    render(<RequestsOverview {...props()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Unlock' }));
    await screen.findByLabelText('Admin passphrase');
    expect(screen.queryByText(/Hint:/)).toBeNull();
  });

  it('a malformed hint is reported next to the button, no passphrase is asked', async () => {
    keyFileText = JSON.stringify({ ...JSON.parse(hintedKeyFile), hint: 'x'.repeat(81) });
    render(<RequestsOverview {...props()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Unlock' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/the hint is malformed/);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the admin key kept in the page (decision 92)', () => {
  it('after the first load the page shows the chip "Unlocked < 5 min", once, and the NEXT load asks no passphrase and signs with the held key', async () => {
    // The chip is written once by the view, after the page header (machine:AdminKeyChip), not by the component.
    render(
      <>
        <AdminKeyChip />
        <RequestsOverview {...props()} />
      </>,
      { wrapper: HeaderActionsHost },
    );
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
    await load();
    const bar = await screen.findByTestId('unlocked-key-chip');
    expect(bar).toHaveTextContent(/Unlocked (~5|< 5) min/);
    expect(within(bar).getByRole('button', { name: /^Admin key menu/ })).toBeInTheDocument();
    expect(screen.getAllByTestId('unlocked-key-chip')).toHaveLength(1);

    // With the key held, Refresh signs and pulls at once: no dialog, no passphrase. The key indicator exists ONCE for the page.
    expect(screen.getAllByTestId('key-time')).toHaveLength(1);
    expect(screen.queryByTestId('unlocked-key-bar')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(calls.filter((c) => c.url === 'POST /api/modules/machine/requests/remote')).toHaveLength(4), { timeout: 5000 });
    expect(screen.queryByRole('dialog')).toBeNull();
    const posts = calls.filter((c) => c.url === 'POST /api/modules/machine/requests/remote');
    for (const p of posts) {
      const { machine, request } = p.body as { machine: string; request: unknown };
      expect(verifyRequestsList(request, { adminPublicKey: admin.publicKey, selfUuid: machine, peerUuid: SELF, now: Math.floor(Date.now() / 1000) })).toMatchObject({ ok: true });
    }

    // Lock now brings the passphrase prompt back.
    await userEvent.click(within(screen.getByTestId('unlocked-key-chip')).getByRole('button', { name: /^Admin key menu/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Lock now' }));
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Unlock' }));
    expect(await within(await screen.findByRole('dialog')).findByLabelText('Admin passphrase')).toBeInTheDocument();
  }, 120_000);
});

describe('a failed source of the page', () => {
  it('the requests could not be read: the notice of the page (what it is, Retry), never "no request is waiting"', async () => {
    const onRefresh = vi.fn(async () => undefined);
    render(<RequestsOverview {...props({ self: undefined, held: undefined, pending: undefined, sourceErrors: { requests: { message: 'boom', status: 500 } }, onRefresh })} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Internal error: the requests could not be loaded because of a bug in this page or in the module (HTTP 500).');
    expect(screen.queryByText(/No request is waiting for approval|Nothing is waiting/)).toBeNull();
    expect(screen.queryByText(/No held request/)).toBeNull();
    expect(screen.queryByLabelText('Machine')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('the machines could not be read but the requests were: the notice is above the requests, which stay', () => {
    render(<RequestsOverview {...props({ sourceErrors: { machines: { message: 'the machine daemon is not running (no daemon.port.json): start it with the daemon command', status: 503 } }, onRefresh: async () => undefined })} />);
    expect(screen.getByText('Could not reach the machine daemon, so the machines cannot be loaded.')).toBeInTheDocument();
    expect(rowOf('ls')).toBeInTheDocument();
  });

  it('the same daemon failure on the requests and on the machines is ONE alert with ONE Retry, naming both', () => {
    const down = { message: 'the machine daemon is not running (no daemon.port.json): start it with `machine daemon`', status: 503 };
    render(<RequestsOverview {...props({ self: undefined, held: undefined, pending: undefined, sourceErrors: { requests: down, machines: down }, onRefresh: async () => undefined })} />);
    expect(screen.getAllByText(/Could not reach the machine daemon/)).toHaveLength(1);
    expect(screen.getByText('Could not reach the machine daemon, so the requests and the machines cannot be loaded.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  });

  it('two different failures stay two alerts', () => {
    render(<RequestsOverview {...props({ sourceErrors: { requests: { message: 'boom', status: 500 }, machines: { message: 'the machine daemon is not running (no daemon.port.json): start it', status: 503 } }, onRefresh: async () => undefined })} />);
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(2);
  });

  it('the failure of ANOTHER source is not this page', () => {
    render(<RequestsOverview {...props({ sourceErrors: { candidacies: { message: 'boom', status: 500 } } })} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('this machine only (before anything is loaded)', () => {
  it('shows its own held and refused requests, and the machine filter lists every trusted machine', async () => {
    render(<RequestsOverview {...props()} />);
    expect(rowOf('ls')).toBeInTheDocument();
    expect(screen.queryByText('df -h')).toBeNull();
    await showAll();
    expect(screen.getByText('df -h')).toBeInTheDocument();
    expect(machineFilterButton()).toHaveTextContent('All machines');
    await openMachineFilter();
    expect(within(screen.getByRole('dialog', { name: 'Machine' })).getAllByRole('checkbox').map((c) => c.closest('label')?.textContent)).toEqual(['midgard2 (this machine)', 'thinkcentre', 'laptop']);
    await closeMachineFilter();
  });

  it('a machine that is not the admin one says where to go and offers no load button', () => {
    render(<RequestsOverview {...props({ remote: { available: false, note: 'Only the admin machine can ask the other machines. Run `machine requests <machine>` there.' } })} />);
    expect(screen.getByText(/Only the admin machine can ask/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /other machines/ })).toBeNull();
  });

  it('does not claim the page shows only this machine: nothing in it says the page cannot ask a peer', () => {
    const { container } = render(<RequestsOverview {...props()} />);
    expect(container.textContent).not.toMatch(/cannot ask a peer|THIS machine/);
  });
});

describe('loading the other machines', () => {
  it('asks the PIN, then the admin passphrase in the existing dialog, and posts one signed read-only request per peer (never the passphrase)', async () => {
    render(<RequestsOverview {...props()} />);
    await load();
    expect(elevate).toHaveBeenCalledTimes(1);
    const posts = calls.filter((c) => c.url === 'POST /api/modules/machine/requests/remote');
    expect(posts.map((p) => (p.body as { machine: string }).machine)).toEqual([THINK, LAPTOP]);
    for (const p of posts) {
      const { machine, request } = p.body as { machine: string; request: unknown };
      expect(verifyRequestsList(request, { adminPublicKey: admin.publicKey, selfUuid: machine, peerUuid: SELF, now: Math.floor(Date.now() / 1000) })).toMatchObject({ ok: true });
    }
    expect(JSON.stringify(calls)).not.toContain(PASSPHRASE);
  }, 120_000);

  it('shows the held requests of the other machines next to this machine\'s own, with the machine named, Allow for that machine and Deny (sent to that machine)', async () => {
    render(<RequestsOverview {...props()} />);
    await load();
    const item = rowOf('hostname');
    expect(within(item).getByText('thinkcentre')).toBeInTheDocument();
    expect(item).toHaveTextContent('midgard2 -> thinkcentre');
    expect(within(item).getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(within(item).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(within(item).queryByText(/machine requests --deny/)).toBeNull();
    // This machine's own row keeps its Deny button.
    expect(within(rowOf('ls')).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    // The request refused earlier on thinkcentre is a row of the same table, behind the All chip.
    expect(screen.queryByText('ver')).toBeNull();
    await showAll();
    expect(within(rowOf('ver')).getByText('thinkcentre')).toBeInTheDocument();
  }, 120_000);

  it('the machine filter narrows every section to one machine, and back to all', async () => {
    render(<RequestsOverview {...props()} />);
    await load();
    await showAll();
    expect(rowCommands().sort()).toEqual(['df -h', 'hostname', 'ls', 'ver']);
    await toggleMachines('thinkcentre');
    expect(machineFilterButton()).toHaveTextContent('thinkcentre');
    expect(screen.queryByText('ls')).toBeNull();
    expect(rowOf('hostname')).toBeInTheDocument();
    expect(screen.queryByText('df -h')).toBeNull();
    expect(rowCommands().sort()).toEqual(['hostname', 'ver']);
    await toggleMachines('thinkcentre', 'midgard2 (this machine)');
    expect(rowOf('ls')).toBeInTheDocument();
    expect(screen.queryByText('hostname')).toBeNull();
    expect(rowCommands().sort()).toEqual(['df -h', 'ls']);
    await toggleMachines('midgard2 (this machine)');
    expect(machineFilterButton()).toHaveTextContent('All machines');
    expect(rowCommands().sort()).toEqual(['df -h', 'hostname', 'ls', 'ver']);
  }, 120_000);

  it('several machines can be chosen at once: the sections of each of them stay, the others go; Clear brings every machine back', async () => {
    render(<RequestsOverview {...props()} />);
    await load();
    await toggleMachines('thinkcentre', 'midgard2 (this machine)');
    expect(machineFilterButton()).toHaveTextContent('midgard2 (this machine) +1');
    expect(rowOf('ls')).toBeInTheDocument();
    expect(rowOf('hostname')).toBeInTheDocument();
    await openMachineFilter();
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await closeMachineFilter();
    expect(machineFilterButton()).toHaveTextContent('All machines');
    expect(rowCommands().sort()).toEqual(['hostname', 'ls']);
  }, 120_000);

  it('a peer that cannot answer is told by its chip and by one plain line with Retry (MACH-214); the other peers are still shown', async () => {
    remoteAnswer = (machine) => (machine === LAPTOP ? new Error('cannot reach laptop: no address known; run `machine peer connect laptop --address <host:port>`') : thinkPage);
    render(<RequestsOverview {...props()} />);
    await load();
    expect(await screen.findByLabelText(/^laptop: Unreachable/, undefined, { timeout: 6_000 })).toBeInTheDocument();
    expect(screen.getByText('laptop is unreachable: its requests are not shown.')).toBeVisible();
    // The command that fixes it is in the tooltip of the chip only.
    expect(screen.queryAllByText(/peer connect/).filter((e) => e.closest('[role="tooltip"]') === null)).toEqual([]);
    expect(rowOf('hostname')).toBeInTheDocument();
  }, 120_000);

  it('a wrong passphrase keeps the dialog open with the message, and posts nothing', async () => {
    render(<RequestsOverview {...props()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Unlock' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), 'not the passphrase');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and show' }));
    expect(await within(dialog).findByRole('alert', {}, { timeout: 20_000 })).toHaveTextContent(/passphrase/i);
    // The unsigned peek of the page may have gone out; nothing signed did.
    expect(calls.filter((c) => c.url === 'POST /api/modules/machine/requests/remote')).toEqual([]);
  }, 120_000);

  it('a cancelled PIN is reported and no dialog opens', async () => {
    elevate.mockRejectedValueOnce(new Error('Sensitive action cancelled: PIN not entered'));
    render(<RequestsOverview {...props()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Unlock' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/PIN not entered/);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('request notices (reported by other machines, no passphrase)', () => {
  const NOTICE_ID = 'cccc3333-0000-4000-8000-000000000000';
  const RECEIVED = Math.floor(new Date(2026, 10, 21, 14, 2, 30).getTime() / 1000);
  const notice = (over: Partial<NoticeData> = {}): NoticeData => ({ id: NOTICE_ID, machine: LAPTOP, machineName: 'laptop', peerText: 'thinkcentre', peer: THINK, shell: 'sh', command: 'uptime', commandTruncated: false, state: 'held', secondsLeft: 300, receivedAt: RECEIVED, ...over });
  const NOTE = 'Reported by laptop at 14:02, not read just now.';

  it('shows a held notice next to the own rows, labelled with the machine that reported it, with the short status line (the full note in Details), Allow and Deny', async () => {
    render(<RequestsOverview {...props({ notices: [notice()] })} />);
    await readOnce();
    const item = rowOf('uptime');
    expect(within(item).getByText('laptop')).toBeInTheDocument();
    // A badge, no sentence: its tooltip says what it means (the info is from the notice of the other machine, not read just now).
    expect(await hoverTip(within(item).getByText('Reported'))).toBe(NOTE);
    expect(within(item).queryByText(/may be out of date/)).toBeNull();
    // The full note is in the open row of the table.
    await userEvent.click(within(item).getByRole('button', { name: 'Expand row' }));
    expect(screen.getByLabelText('Details of uptime')).toHaveTextContent(NOTE);
    expect(within(item).getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(within(item).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(within(item).queryByText(/machine requests --deny/)).toBeNull();
    expect(within(item).getByText(/5 min left|4 min left/)).toBeInTheDocument();
    // The own row is untouched.
    expect(within(rowOf('ls')).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });

  it('Allow of a notice row goes through the existing allow flow for the machine of the row', async () => {
    render(<RequestsOverview {...props({ notices: [notice()] })} />);
    await readOnce();
    await userEvent.click(within(rowOf('uptime')).getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(calls.some((c) => c.url === `GET /api/modules/machine/allow/${LAPTOP}`)).toBe(true));
  });

  it('shows the command as plain text: markup in it is never interpreted', async () => {
    const nasty = '<b id="x">bold</b><img src=x onerror=alert(1)>';
    const { container } = render(<RequestsOverview {...props({ held: [], notices: [notice({ command: nasty })] })} />);
    await readOnce();
    expect(container.querySelector('b#x')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(nasty);
  });

  it('a truncated command is flagged and has no Allow button', async () => {
    render(<RequestsOverview {...props({ notices: [notice({ commandTruncated: true })] })} />);
    await readOnce();
    const item = rowOf('uptime');
    // The table draws the Allow of a row that cannot be allowed, disabled.
    expect(within(item).getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(within(item).getByText(/command is truncated/i)).toBeInTheDocument();
  });

  it('a refused notice is a row of the machine, in its own section, with the note and Allow', async () => {
    render(<RequestsOverview {...props({ notices: [notice({ state: 'refused', secondsLeft: null, command: 'whoami' })] })} />);
    // A refused request is a row of the one table, behind the All chip.
    expect(screen.queryByTestId('notice-note')).toBeNull();
    await showAll();
    const row = screen.getByTestId('notice-note').closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('whoami');
    // The word Reported as a badge (no sentence in the cell); what it means is its tooltip.
    expect(visibleText(within(row).getByTestId('notice-note'))).toBe('Reported');
    expect(await hoverTip(within(within(row).getByTestId('notice-note')).getByText('Reported'))).toBe(NOTE);
    expect(within(row).queryByText(/may be out of date/)).toBeNull();
    expect(within(row).getByRole('button', { name: 'Allow' })).toBeInTheDocument();
  });

  it('a damaged store is a visible warning: one line, the message in its Details', async () => {
    render(<RequestsOverview {...props({ noticesError: 'notices.json is damaged: delete /home/u/.config/machine/notices.json' })} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Notices from the other machines may be missing.');
    expect(alert).not.toHaveTextContent(/notices\.json|\/home/);
    await userEvent.click(within(alert.closest('div.flex-col.gap-1') as HTMLElement).getByRole('button', { name: /Details/ }));
    expect(screen.getByText('notices.json is damaged: delete /home/u/.config/machine/notices.json')).toBeInTheDocument();
  });


  it('no notice and no error: nothing is added', () => {
    render(<RequestsOverview {...props({ notices: [], noticesError: '' })} />);
    expect(screen.queryByText('Reported')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('after loading, the live rows of a machine replace its notices (same request id once, a request that is gone disappears), the others stay', async () => {
    const live = { ...thinkPage, waiting: [{ ...thinkPage.waiting[0], id: NOTICE_ID, command: 'hostname' }] };
    remoteAnswer = (machine) => (machine === THINK ? live : laptopPage);
    const list = [notice({ machine: THINK, machineName: 'thinkcentre', command: 'hostname' }), notice({ id: 'dddd4444-0000-4000-8000-000000000000', command: 'gone' })];
    render(<RequestsOverview {...props({ notices: list })} />);
    await readOnce();
    expect(screen.getAllByText('Reported')).toHaveLength(2);
    await load();
    expect(screen.queryByText('Reported')).toBeNull();
    expect(rowCommands().filter((c) => c === 'hostname')).toHaveLength(1);
    expect(screen.queryByText('gone')).toBeNull();
  }, 120_000);

  it('a machine that could not answer keeps its notices on screen', async () => {
    remoteAnswer = (machine) => (machine === LAPTOP ? new Error('cannot reach laptop') : thinkPage);
    render(<RequestsOverview {...props({ notices: [notice()] })} />);
    await load();
    expect(within(rowOf('uptime')).getByText('Reported')).toBeInTheDocument();
  }, 120_000);

  describe('the first read (MACH-136): stored notices of a machine are not flashed before its live answer', () => {
    const stale = (over: Partial<NoticeData> = {}) => notice({ machine: THINK, machineName: 'thinkcentre', id: 'eeee5555-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null, command: 'stale-cmd', ...over });
    const deferred = () => {
      let resolve!: (v: unknown) => void;
      let reject!: (e: Error) => void;
      const promise = new Promise<unknown>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    it('before the answer no stale row of that machine shows; an ok answer then shows its live rows only', async () => {
      const think = deferred();
      peekAnswer = (m) => (m === THINK ? think.promise : Promise.resolve(laptopPage));
      render(<RequestsOverview {...props({ notices: [stale(), stale({ id: 'ffff6666-0000-4000-8000-000000000000', command: 'stale-2' })] })} />);
      await showAll();
      await waitFor(() => expect(calls.filter((c) => c.url === 'POST /api/modules/machine/requests/peek')).toHaveLength(2));
      expect(screen.queryByText('stale-cmd')).toBeNull();
      expect(screen.queryByText('stale-2')).toBeNull();
      think.resolve(thinkPage);
      await waitFor(() => expect(rowCommands()).toContain('hostname'));
      expect(screen.queryByText('stale-cmd')).toBeNull();
      expect(screen.queryByText('stale-2')).toBeNull();
      expect(screen.queryByText('Reported')).toBeNull();
    });

    it('a failed answer shows the notices of that machine as soon as the failure is known', async () => {
      const think = deferred();
      peekAnswer = (m) => (m === THINK ? think.promise : Promise.resolve(laptopPage));
      render(<RequestsOverview {...props({ notices: [stale({ state: 'held', secondsLeft: 300 })] })} />);
      await waitFor(() => expect(calls.filter((c) => c.url === 'POST /api/modules/machine/requests/peek')).toHaveLength(2));
      expect(screen.queryByText('stale-cmd')).toBeNull();
      think.reject(new Error('thinkcentre is offline'));
      expect(await screen.findByText('stale-cmd')).toBeInTheDocument();
    });

    it('with nothing else on the page the table says it is reading, never that nothing is waiting', async () => {
      const think = deferred();
      peekAnswer = (m) => (m === THINK ? think.promise : Promise.resolve(laptopPage));
      render(<RequestsOverview {...props({ held: [], pending: [], notices: [stale({ state: 'held', secondsLeft: 300 })] })} />);
      await waitFor(() => expect(calls.filter((c) => c.url === 'POST /api/modules/machine/requests/peek')).toHaveLength(2));
      expect(screen.getByText(/Reading the requests of thinkcentre/)).toBeInTheDocument();
      expect(screen.queryByText(/Nothing is waiting/)).toBeNull();
      think.reject(new Error('thinkcentre is offline'));
      expect(await screen.findByText('stale-cmd')).toBeInTheDocument();
      expect(screen.queryByText(/Reading the requests/)).toBeNull();
    });

    it('where no read can happen (the page may not ask the others) the notices show at once', () => {
      render(<RequestsOverview {...props({ remote: { available: false, note: '' }, notices: [stale({ state: 'held', secondsLeft: 300 })] })} />);
      expect(rowOf('stale-cmd')).toBeInTheDocument();
    });

    it('a later read never hides the rows again', async () => {
      peekAnswer = (m) => (m === THINK ? Promise.reject(new Error('thinkcentre is offline')) : Promise.resolve(laptopPage));
      render(<RequestsOverview {...props({ notices: [stale({ state: 'held', secondsLeft: 300 })] })} />);
      expect(await screen.findByText('stale-cmd')).toBeInTheDocument();
      const never = deferred();
      peekAnswer = () => never.promise;
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await waitFor(() => expect(calls.filter((c) => c.url === 'POST /api/modules/machine/requests/peek').length).toBeGreaterThanOrEqual(4));
      expect(screen.getByText('stale-cmd')).toBeInTheDocument();
    });
  });

  it('the machine filter applies to notices', async () => {
    render(<RequestsOverview {...props({ notices: [notice()] })} />);
    await readOnce();
    await toggleMachines('thinkcentre');
    expect(screen.queryByText('uptime')).toBeNull();
    // One opening of the list per choice.
    await toggleMachines('thinkcentre');
    expect(rowOf('uptime')).toBeInTheDocument();
    await toggleMachines('laptop');
    expect(rowOf('uptime')).toBeInTheDocument();
    expect(screen.queryByText('ls')).toBeNull();
  });
});

describe('Safer mode (confirm risky lifetimes), kept in this browser', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it('is OFF by default and writes nothing until chosen', () => {
    render(<RequestsOverview {...props()} />);
    expect(screen.getByRole('switch', { name: 'Safer mode: confirm risky lifetimes' })).toHaveAttribute('aria-checked', 'false');
    expect(window.localStorage.getItem('machine:requests:saferMode')).toBeNull();
  });

  it('turning it on is stored and remembered by the next page', async () => {
    const { unmount } = render(<RequestsOverview {...props()} />);
    await userEvent.click(screen.getByRole('switch', { name: 'Safer mode: confirm risky lifetimes' }));
    expect(window.localStorage.getItem('machine:requests:saferMode')).toBe('on');
    unmount();
    render(<RequestsOverview {...props()} />);
    expect(screen.getByRole('switch', { name: 'Safer mode: confirm risky lifetimes' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('a browser storage that cannot be read', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('is reported in one line, by the Safer mode switch', () => {
    // Only OUR keys are unreadable: the dev A/B hooks (`ab.<id>`) read the same storage and are not what this test is about.
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key: string) => {
      if (key.startsWith('ab.')) {
        return null;
      }
      throw new Error('denied');
    });
    render(<RequestsOverview {...props()} />);
    const alerts = screen.getAllByRole('alert').map((a) => a.textContent ?? '');
    // The Allow style switch is gone with layout A: the Safer mode switch reports the unreadable storage, once.
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/cannot be read \(denied\)/);
  });
});

describe('expired notices and Dismiss (decision 100)', () => {
  const RECEIVED = Math.floor(new Date(2026, 10, 21, 14, 2, 30).getTime() / 1000);
  const idOf = (n: number): string => `eeee000${n}-0000-4000-8000-000000000000`;
  const notice = (n: number, over: Partial<NoticeData> = {}): NoticeData => ({ id: idOf(n), machine: THINK, machineName: 'thinkcentre', peerText: 'midgard2', peer: SELF, shell: 'sh', command: `echo ${n}`, commandTruncated: false, state: 'held', secondsLeft: 0, receivedAt: RECEIVED, ...over });
  const dismissCalls = () => calls.filter((c) => c.url === 'POST /api/modules/machine/dismiss-notice');
  // The expired requests are behind the closed fold "Expired (N)".
  const openExpired = async (n: number) => userEvent.click(screen.getByRole('button', { name: new RegExp(`Expired \\(${n}\\)`) }));

  it('shows a held request past its deadline as Expired, apart from the live ones, with Dismiss and without Allow or Deny', async () => {
    render(<RequestsOverview {...props({ held: [], expired: [notice(1)] } as Partial<RequestsOverviewProps>)} />);
    expect(screen.getByRole('button', { name: /Expired \(1\)/ })).toHaveAttribute('aria-expanded', 'false');
    await openExpired(1);
    const row = screen.getByRole('listitem', { name: 'Expired request echo 1' });
    expect(within(row).getByText('thinkcentre')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Dismiss echo 1' })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /Allow|Deny/ })).toBeNull();
    // Not a live row of the table.
    expect(rowCommands()).not.toContain('echo 1');
  });

  it('a live row is unaffected: no Dismiss on it, and it stays next to the expired ones', async () => {
    render(<RequestsOverview {...props({ expired: [notice(1)] } as Partial<RequestsOverviewProps>)} />);
    await openExpired(1);
    const live = rowOf('ls');
    expect(within(live).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(within(live).queryByRole('button', { name: /Dismiss/ })).toBeNull();
  });

  it('Dismiss posts {machine, id} without the PIN dialog, removes the row at once and refreshes the page data', async () => {
    const onRefresh = vi.fn(async () => undefined);
    render(<RequestsOverview {...props({ held: [], expired: [notice(1), notice(2)], onRefresh } as Partial<RequestsOverviewProps>)} />);
    await openExpired(2);
    await userEvent.click(within(screen.getByRole('listitem', { name: 'Expired request echo 1' })).getByRole('button', { name: 'Dismiss echo 1' }));
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Expired request echo 1' })).toBeNull());
    expect(dismissCalls()).toEqual([{ url: 'POST /api/modules/machine/dismiss-notice', body: { machine: THINK, id: idOf(1) } }]);
    expect(elevate).not.toHaveBeenCalled();
    expect(screen.getByRole('listitem', { name: 'Expired request echo 2' })).toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalledWith('requests');
  });

  it('a dismissed row stays gone when the page reloads its data (the daemon no longer lists it)', async () => {
    const { rerender } = render(<RequestsOverview {...props({ held: [], expired: [notice(1), notice(2)] } as Partial<RequestsOverviewProps>)} />);
    await openExpired(2);
    await userEvent.click(within(screen.getByRole('listitem', { name: 'Expired request echo 1' })).getByRole('button', { name: 'Dismiss echo 1' }));
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Expired request echo 1' })).toBeNull());
    rerender(<RequestsOverview {...props({ held: [], expired: [notice(2)] } as Partial<RequestsOverviewProps>)} />);
    expect(screen.queryByRole('listitem', { name: 'Expired request echo 1' })).toBeNull();
    expect(screen.getByRole('listitem', { name: 'Expired request echo 2' })).toBeInTheDocument();
  });

  it('Clear expired is offered only above two rows, posts {expired: true} and clears them all', async () => {
    const { unmount } = render(<RequestsOverview {...props({ held: [], expired: [notice(1), notice(2)] } as Partial<RequestsOverviewProps>)} />);
    await openExpired(2);
    expect(screen.queryByRole('button', { name: 'Clear expired' })).toBeNull();
    unmount();
    render(<RequestsOverview {...props({ held: [], expired: [notice(1), notice(2), notice(3)] } as Partial<RequestsOverviewProps>)} />);
    await openExpired(3);
    await userEvent.click(screen.getByRole('button', { name: 'Clear expired' }));
    // No expired request left: the fold is gone.
    await waitFor(() => expect(screen.queryByRole('button', { name: /Expired/ })).toBeNull());
    expect(dismissCalls()).toEqual([{ url: 'POST /api/modules/machine/dismiss-notice', body: { expired: true } }]);
    expect(screen.queryByRole('listitem', { name: /Expired request/ })).toBeNull();
  });

  it('a refused dismiss keeps the row and shows the daemon sentence', async () => {
    dismissError = 'no request notice with the id x from that machine: it is already gone; reload the Requests page';
    render(<RequestsOverview {...props({ held: [], expired: [notice(1)] } as Partial<RequestsOverviewProps>)} />);
    await openExpired(1);
    await userEvent.click(within(screen.getByRole('listitem', { name: 'Expired request echo 1' })).getByRole('button', { name: 'Dismiss echo 1' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already gone; reload the Requests page/);
    expect(screen.getByRole('listitem', { name: 'Expired request echo 1' })).toBeInTheDocument();
  });

  it('the own pending rows of this machine have no Dismiss (they come from its audit log, not from a notice)', async () => {
    render(<RequestsOverview {...props()} />);
    await showAll();
    expect(screen.queryByRole('button', { name: /Dismiss/ })).toBeNull();
  });
});

// #98: the history is the audit log of THIS machine only. Layout B keeps it behind the closed fold "Recent activity (N)" (the 5 newest rows, no Kind column).
describe('history of this machine (#98)', () => {
  const HISTORY = [{ at: 1000, whenText: '2 min ago', peerText: 'laptop', kind: 'run', text: 'ran uname', unverified: false }];
  const view = () => render(<RequestsOverview {...props({ history: HISTORY })} />);
  const openHistory = async (n = 1) => userEvent.click(screen.getByRole('button', { name: new RegExp(`Recent activity \\(${n}\\)`) }));

  it('is closed by default, and shown for all machines and for this machine', async () => {
    view();
    expect(screen.getByRole('button', { name: /Recent activity \(1\)/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('ran uname')).toBeNull();
    await openHistory();
    expect(screen.getByText('ran uname')).toBeInTheDocument();
    await toggleMachines('midgard2 (this machine)');
    expect(screen.getByText('ran uname')).toBeInTheDocument();
  });

  it('is hidden while a peer filter is active, and comes back with All machines', async () => {
    view();
    await openHistory();
    await toggleMachines('thinkcentre');
    expect(screen.queryByRole('button', { name: /Recent activity/ })).toBeNull();
    expect(screen.queryByText('ran uname')).toBeNull();
    await toggleMachines('thinkcentre');
    // The fold is drawn again, closed.
    await openHistory();
    expect(screen.getByText('ran uname')).toBeInTheDocument();
  });

  it('puts the tooltip of the row on the What cell', async () => {
    render(<RequestsOverview {...props({ history: [{ at: 1000, whenText: 'now', peerText: 'laptop', kind: 'session', text: 'The daemon was stopped', textTitle: 'daemon-stopping (command)', unverified: false }] })} />);
    await openHistory();
    expect(describedTip(screen.getByText('The daemon was stopped'))).toBe('daemon-stopping (command)');
  });

  it('has no fold when this machine has no entry', () => {
    render(<RequestsOverview {...props({ history: [] })} />);
    expect(screen.queryByRole('button', { name: /Recent activity/ })).toBeNull();
  });
});

// D-clear-history: a view filter kept in this browser, never a deletion.
describe('clear history (a view filter)', () => {
  const KEY = `machine:requests:historyClearedBefore:${SELF}`;
  const row = (at: number, text: string) => ({ at, whenText: `${at} s`, peerText: 'laptop', kind: 'run', text, unverified: false });
  const HISTORY = [row(300, 'ran newest'), row(200, 'ran middle'), row(100, 'ran oldest')];
  const openHistory = async (n: number) => userEvent.click(screen.getByRole('button', { name: new RegExp(`Recent activity \\(${n}\\)`) }));
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('Clear history hides every row shown, stores the newest time for this machine and says how many are hidden', async () => {
    render(<RequestsOverview {...props({ history: HISTORY })} />);
    await openHistory(3);
    await userEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(screen.queryByText('ran newest')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show cleared (3)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear history' })).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBe('300');
  });

  it('Show cleared brings the rows back and forgets the marker', async () => {
    render(<RequestsOverview {...props({ history: HISTORY })} />);
    await openHistory(3);
    await userEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show cleared (3)' }));
    await openHistory(3);
    expect(screen.getByText('ran newest')).toBeInTheDocument();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('a stored marker hides the rows at or before it on load and keeps the newer ones', async () => {
    window.localStorage.setItem(KEY, '200');
    render(<RequestsOverview {...props({ history: HISTORY })} />);
    await openHistory(1);
    expect(screen.getByText('ran newest')).toBeInTheDocument();
    expect(screen.queryByText('ran middle')).toBeNull();
    expect(screen.queryByText('ran oldest')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show cleared (2)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear history' })).toBeInTheDocument();
  });

  it('the marker of another machine hides nothing', async () => {
    window.localStorage.setItem(`machine:requests:historyClearedBefore:${THINK}`, '999');
    render(<RequestsOverview {...props({ history: HISTORY })} />);
    await openHistory(3);
    expect(screen.getByText('ran oldest')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show cleared/ })).toBeNull();
  });

  it('no Clear history button while there is no row to clear', () => {
    render(<RequestsOverview {...props({ history: [] })} />);
    expect(screen.queryByRole('button', { name: 'Clear history' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Recent activity/ })).toBeNull();
  });

  it('a storage that refuses the write says so with the fix, and the rows stay hidden for this page', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    render(<RequestsOverview {...props({ history: HISTORY })} />);
    await openHistory(3);
    await userEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(screen.queryByText('ran newest')).toBeNull();
    expect(screen.getByText(/quota.*this page only.*site data/)).toBeInTheDocument();
  });

  it('a storage that cannot be read says so with the fix and shows the whole history', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key: string) => {
      if (key.startsWith('ab.')) {
        return null;
      }
      throw new Error('denied');
    });
    render(<RequestsOverview {...props({ history: HISTORY })} />);
    await openHistory(3);
    expect(screen.getByText('ran oldest')).toBeInTheDocument();
    expect(screen.getByText(/History view:.*denied.*not remembered.*site data/)).toBeInTheDocument();
  });

  it('a stored marker that is not a time is reported and the whole history is shown', async () => {
    window.localStorage.setItem(KEY, 'yesterday');
    render(<RequestsOverview {...props({ history: HISTORY })} />);
    await openHistory(3);
    expect(screen.getByText('ran oldest')).toBeInTheDocument();
    expect(screen.getByText(/"yesterday" is not a time/)).toBeInTheDocument();
  });
});

describe('what the table says about its state', () => {
  it('only a refused request: nothing waits, and the table says so; the refused one is behind its chip', async () => {
    render(<RequestsOverview {...props({ held: [] })} />);
    expect(screen.queryByText('df -h')).toBeNull();
    expect(screen.getByText(/Nothing is waiting/)).toBeInTheDocument();
    await showAll();
    expect(rowOf('df -h')).toBeInTheDocument();
    expect(screen.queryByText(/Held requests/)).toBeNull();
    expect(screen.queryByText(/Waiting for approval/)).toBeNull();
  });

  it('nothing at all: "Nothing is waiting." only, no section heading of the held requests', () => {
    render(<RequestsOverview {...props({ held: [], pending: [] })} />);
    expect(screen.getByText('Nothing is waiting.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'A caller is waiting now' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Answered just now' })).toBeNull();
  });
});
