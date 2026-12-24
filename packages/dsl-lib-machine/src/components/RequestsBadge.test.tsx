import { encryptAdminKey, generateSigningKeyPair } from '@wadeck-app/machine-core';
import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { RequestsOverview, type RequestsOverviewProps } from './RequestsOverview.js';
import { toggleMachines } from '../testMachineFilter.js';

// The figure next to "Requests" in the side menu (the shell's entry indicator "machine/requests"): the requests waiting for the admin's answer on every machine the page
// lists, as soon as the page knows them. The shell reads the local route only; the pulled lists of the other machines exist only in this page, so the page sets the figure.

const SELF = '22222222-2222-4222-8222-222222222222';
const LAPTOP = '33333333-3333-4333-8333-333333333333';
const THINK = '11111111-1111-4111-8111-111111111111';
const PASSPHRASE = 'correct horse battery staple 7391';
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const MACHINES = [
  { uuid: SELF, name: 'midgard2', self: true },
  { uuid: THINK, name: 'thinkcentre' },
  { uuid: LAPTOP, name: 'laptop' },
];
const ALLOW = { available: true, machine: { uuid: SELF, name: 'midgard2' }, note: '' };
const heldRow = (id: string, command: string) => ({ id, peerText: 'x', peer: SELF, shell: 'sh', command, secondsLeft: 540, askedText: '10 s ago', countText: 'waiting now', nextCommand: 'x', nextWhere: '' });
const refusedRow = (command: string) => ({ peerText: 'x', peer: SELF, shell: 'sh', command, countText: '1 time', firstSeenText: '1 h ago', lastSeenText: '1 h ago', nextCommand: 'x', nextWhere: '' });
const pageOf = (uuid: string, name: string, waiting: unknown[], pending: unknown[]) => ({
  machine: { uuid, name },
  policyMode: 'admin',
  allow: { available: true, machine: { uuid, name }, note: '' },
  count: waiting.length + pending.length,
  waiting,
  denyNote: '',
  pending,
  pendingTotal: pending.length,
  chainOk: true,
  chainText: '',
  notes: [],
});

// Last indicator set for the entry (undefined: never set; null: cleared).
let indicator: { count?: number } | null | undefined;
const onEvent = (e: Event) => {
  const detail = (e as CustomEvent<{ id: string; indicator: { count?: number } | null }>).detail;
  if (detail.id === 'machine/requests') {
    indicator = detail.indicator;
  }
};

beforeEach(() => {
  indicator = undefined;
  // A row the owner hides is kept in the browser storage: nothing of a test may reach the next one.
  window.localStorage.clear();
  window.addEventListener('app-core:entry-indicator', onEvent);
  adminKeyHolder.reset();
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    if (url === 'POST /api/modules/machine/requests/peek') {
      throw new Error(`${(body as { machine: string }).machine === THINK ? 'thinkcentre' : 'laptop'} does not list you as a recipient of its request notices, so you may not read its requests without the admin key: add this machine with notify-to on the admin machine, or unlock the admin key to list them with a signed request`);
    }
    if (url === 'POST /api/modules/machine/requests/remote') {
      const machine = (body as { machine: string }).machine;
      // thinkcentre: 2 held and 1 refused; laptop: nothing held and 2 refused.
      return machine === THINK ? pageOf(THINK, 'thinkcentre', [heldRow('bbbb2222-0000-4000-8000-000000000000', 'hostname'), heldRow('cccc3333-0000-4000-8000-000000000000', 'uptime')], [refusedRow('df')]) : pageOf(LAPTOP, 'laptop', [], [refusedRow('ls'), refusedRow('pwd')]);
    }
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate: vi.fn(async () => undefined), fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  window.removeEventListener('app-core:entry-indicator', onEvent);
  Reflect.deleteProperty(globalThis, '__appCoreEntryIndicators');
  adminKeyHolder.reset();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

// This machine: 1 held and 1 refused.
const props = (over: Partial<RequestsOverviewProps> = {}): RequestsOverviewProps => ({
  self: { uuid: SELF, name: 'midgard2' },
  machines: MACHINES,
  held: [heldRow('aaaa1111-0000-4000-8000-000000000000', 'ls')],
  pending: [refusedRow('ver')],
  allow: ALLOW,
  remote: { available: true, note: '' },
  ...over,
});

async function unlockHolder(): Promise<void> {
  adminKeyHolder.hold(await unlockAdminKey(keyFile, PASSPHRASE, { extractable: false }));
}

// The one table: a row is found by its command (the open row of details has none).
const bodyRows = (): HTMLElement[] => {
  const table = screen.queryByRole('table');
  return table === null ? [] : within(table).getAllByRole('row').slice(1);
};
const commandOf = (r: HTMLElement) => within(r).queryByTestId('command-text')?.textContent ?? '';
const rowOf = (command: string): HTMLElement | undefined => bodyRows().find((r) => commandOf(r).startsWith(command));
const findRow = (command: string) => waitFor(() => {
  const r = rowOf(command);
  expect(r).toBeDefined();
  return r as HTMLElement;
});

describe('the figure of the Requests entry of the side menu', () => {
  it('key locked: counts what is known, this machine (1 held, 1 refused)', async () => {
    render(<RequestsOverview {...props()} />);
    await waitFor(() => expect(indicator).toEqual({ count: 2 }));
  });

  it('key unlocked: follows the pulled lists, held and refused of EVERY machine (2 here + 3 thinkcentre + 2 laptop = 7)', async () => {
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    await findRow('hostname');
    await waitFor(() => expect(indicator).toEqual({ count: 7 }));
  });

  it('from the local count to the pulled one when the key unlocks, without a reload', async () => {
    render(<RequestsOverview {...props()} />);
    await waitFor(() => expect(indicator).toEqual({ count: 2 }));
    await unlockHolder();
    act(() => undefined);
    await waitFor(() => expect(indicator).toEqual({ count: 7 }));
  });

  it('the machine filter of the page does not change the figure', async () => {
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    await waitFor(() => expect(indicator).toEqual({ count: 7 }));
    await toggleMachines('thinkcentre');
    expect(rowOf('ls')).toBeUndefined();
    expect(indicator).toEqual({ count: 7 });
  });

  it('the key locks: the page asks again with the unsigned peek, no unlock line; the figure keeps matching the list (no number the page does not show)', async () => {
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    await waitFor(() => expect(indicator).toEqual({ count: 7 }));
    act(() => adminKeyHolder.lock());
    // In this test no peer lists this machine: the peek is refused, the rows of those peers leave the page, and the figure follows the list (this machine: 1 held, 1 refused).
    await waitFor(() => expect(rowOf('hostname')).toBeUndefined());
    expect(screen.queryByText(/Unlock to refresh|Unlock to see/)).toBeNull();
    await waitFor(() => expect(indicator).toEqual({ count: 2 }));
  });

  // MACH-215 (T8): the figure is the number of ROWS of the table (every state, every machine) as the page shows them now, not the number the sources held when they were read.
  it('a refused row the owner hides leaves the figure at once', async () => {
    render(<RequestsOverview {...props()} />);
    await waitFor(() => expect(indicator).toEqual({ count: 2 }));
    await userEvent.click(screen.getByRole('button', { name: 'Refused' }));
    await userEvent.click(within(await findRow('ver')).getByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(indicator).toEqual({ count: 1 }));
  });

  it('a set with nothing left to decide (every entry already allowed) is no row, so it is not in the figure', async () => {
    const done = { id: 'set-done', name: 'done remote', peer: SELF, peerText: 'laptop', digest: 'abcdef012345', secondsLeft: 3000, askedSecondsAgo: 90, machine: { uuid: SELF, name: 'midgard2' }, lookNote: '', entries: [{ index: 1, id: 'a', shell: 'sh', text: 'uptime', kind: 'exact' as const, hintText: 'no hint', status: 'already-allowed' as const, pickable: false, selected: false }] };
    render(<RequestsOverview {...props({ sets: [done] })} />);
    await waitFor(() => expect(indicator).toEqual({ count: 2 }));
    // Not only at the end: the figure never shows the set, not even for a moment.
    expect(screen.queryByText('done remote')).toBeNull();
  });

  it('a page that leaves clears its figure, the shell goes back to the count of the local route', async () => {
    const { unmount } = render(<RequestsOverview {...props()} />);
    await waitFor(() => expect(indicator).toEqual({ count: 2 }));
    unmount();
    expect(indicator).toBeNull();
  });

  it('nothing waiting anywhere: 0, not a missing figure', async () => {
    render(<RequestsOverview {...props({ held: [], pending: [] })} />);
    await waitFor(() => expect(indicator).toEqual({ count: 0 }));
  });

  it('a source that failed (this machine unknown) sets no figure: the shell keeps the count of the local route, the page does not invent a 0', async () => {
    render(<RequestsOverview {...props({ self: undefined, held: undefined, pending: undefined, sourceErrors: { requests: { message: 'boom', status: 500 } } })} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(indicator ?? null).toBeNull();
  });
});
