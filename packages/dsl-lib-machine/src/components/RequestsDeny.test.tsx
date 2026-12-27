import { encryptAdminKey, generateSigningKeyPair } from '@wadeck-app/machine-core';
import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import type { NoticeData } from '../lib/noticeRows.js';
import { RequestsOverview, type RequestsOverviewProps } from './RequestsOverview.js';

// Deny on the Requests page, every kind of row, key locked and unlocked: no signature, no passphrase, an optional reason, posted to the machine that HOLDS the request
// (none for a row of this machine), and the row is gone or updated afterwards.

const PASSPHRASE = 'correct horse battery staple 7391';
const SELF = '22222222-2222-4222-8222-222222222222';
const THINK = '11111111-1111-4111-8111-111111111111';
const MAC = '33333333-3333-4333-8333-333333333333';
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const MACHINES = [
  { uuid: SELF, name: 'midgard2', self: true },
  { uuid: THINK, name: 'thinkcentre' },
  { uuid: MAC, name: 'mac-m2' },
];
const ID_OWN = 'aaaa1111-0000-4000-8000-000000000000';
const ID_LIVE = 'bbbb2222-0000-4000-8000-000000000000';
const ID_NOTICE = 'cccc3333-0000-4000-8000-000000000000';
const row = (id: string, command: string) => ({ id, peerText: 'thinkcentre', peer: THINK, shell: 'sh', command, secondsLeft: 600, askedText: '5 s ago', countText: 'waiting now', nextCommand: 'x', nextWhere: '' });
const livePage = {
  machine: { uuid: MAC, name: 'mac-m2' },
  policyMode: 'admin',
  allow: { available: true, machine: { uuid: MAC, name: 'mac-m2' }, note: '' },
  count: 1,
  waiting: [row(ID_LIVE, 'queue --version')],
  denyNote: '',
  pending: [],
  pendingTotal: 0,
  chainOk: true,
  chainText: '',
  notes: [],
};
const notice: NoticeData = { id: ID_NOTICE, machine: THINK, machineName: 'thinkcentre', peerText: 'mac-m2', peer: MAC, shell: 'sh', command: 'uptime', commandTruncated: false, state: 'held', secondsLeft: 300, receivedAt: Math.floor(Date.now() / 1000) };

const thinkPage = { ...livePage, machine: { uuid: THINK, name: 'thinkcentre' }, allow: { available: true, machine: { uuid: THINK, name: 'thinkcentre' }, note: '' }, waiting: [row(ID_NOTICE, 'uptime')] };

interface Call { url: string; body: unknown }
let calls: Call[];
let elevate: ReturnType<typeof vi.fn>;
let denyError: string | undefined;
const denies = () => calls.filter((c) => c.url === 'POST /api/modules/machine/deny');

beforeEach(() => {
  adminKeyHolder.reset();
  calls = [];
  denyError = undefined;
  elevate = vi.fn(async () => undefined);
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    calls.push({ url, body });
    if (url === 'GET /api/modules/machine/admin-key') {
      return { file: keyFile };
    }
    // Each peer answers for itself: thinkcentre holds what its notice reported, mac-m2 holds the live one.
    if (url === 'POST /api/modules/machine/requests/remote') {
      return (body as { machine: string }).machine === THINK ? thinkPage : livePage;
    }
    if (url === 'POST /api/modules/machine/deny') {
      if (denyError !== undefined) {
        throw new Error(denyError);
      }
      return { ok: true };
    }
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate, fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  adminKeyHolder.reset();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const props = (over: Partial<RequestsOverviewProps> = {}): RequestsOverviewProps => ({
  self: { uuid: SELF, name: 'midgard2' },
  machines: MACHINES,
  held: [row(ID_OWN, 'ls')],
  pending: [],
  allow: { available: true, machine: { uuid: SELF, name: 'midgard2' }, note: '' },
  remote: { available: true, note: '' },
  notices: [notice],
  ...over,
});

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

let unlocked = false;

async function deny(name: string, reason?: string) {
  // Unlocked, the signed pulls add rows while the table is drawn: wait for them, or the click lands on a row that moved.
  if (unlocked) {
    await findRow('queue --version');
  }
  const item = await findRow(name);
  const button = within(item).getByRole('button', { name: 'Deny' });
  expect(button).toBeEnabled();
  await userEvent.click(button);
  if (reason !== undefined) {
    await userEvent.type(await screen.findByLabelText('Reason for the caller (optional)'), reason);
  }
  await userEvent.click(await screen.findByRole('button', { name: 'Confirm deny' }));
}

describe.each([['locked'], ['unlocked']])('Deny with the key %s', (state) => {
  beforeEach(async () => {
    if (state === 'unlocked') {
      adminKeyHolder.hold(await unlockAdminKey(keyFile, PASSPHRASE, { extractable: false }));
    }
    unlocked = state === 'unlocked';
  });

  it('a row of this machine: posts {id} only (no machine), asks no passphrase, and the row is gone', async () => {
    render(<RequestsOverview {...props()} />);
    await deny('ls');
    await waitFor(() => expect(rowOf('ls')).toBeUndefined());
    expect(denies()).toHaveLength(1);
    expect(denies()[0]?.body).toEqual({ id: ID_OWN });
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    expect(calls.some((c) => c.url === 'GET /api/modules/machine/admin-key' && state === 'locked')).toBe(false);
  });

  it('a row reported by another machine (notice): posts the machine that holds it, with the reason, and the row is gone', async () => {
    render(<RequestsOverview {...props()} />);
    await deny('uptime', 'not now');
    await waitFor(() => expect(rowOf('uptime')).toBeUndefined());
    expect(denies()[0]?.body).toEqual({ id: ID_NOTICE, machine: THINK, reason: 'not now' });
  });

  it('a refusal of the daemon keeps the row, shows the sentence, and nothing else changes', async () => {
    denyError = 'thinkcentre refused the denial: midgard2 is not one of its notice recipients. Run `machine admin notify-to midgard2 thinkcentre`, then deny again';
    render(<RequestsOverview {...props()} />);
    await deny('uptime');
    expect(await screen.findByText(/not one of its notice recipients/)).toBeInTheDocument();
    expect(rowOf('uptime')).toBeDefined();
  });
});

describe('Deny of a row pulled from another machine (key unlocked)', () => {
  it('posts the machine that holds it, and the row is gone', async () => {
    adminKeyHolder.hold(await unlockAdminKey(keyFile, PASSPHRASE, { extractable: false }));
    render(<RequestsOverview {...props({ notices: [] })} />);
    await findRow('queue --version');
    await deny('queue --version');
    await waitFor(() => expect(rowOf('queue --version')).toBeUndefined());
    expect(denies()[0]?.body).toEqual({ id: ID_LIVE, machine: MAC });
  }, 60_000);
});
