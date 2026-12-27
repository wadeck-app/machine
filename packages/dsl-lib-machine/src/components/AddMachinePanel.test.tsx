import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AllowApi } from '../lib/allowFlow.js';
import { AddMachinePanel } from './AddMachinePanel.js';

// "Add a machine" on the Candidacies page (decision 179, relay-free.md 3.5, app-module-parity P2.10): the person opens an acceptance window on this machine, reads the PIN ONCE,
// types it on the new machine with `machine join --via <address>`, sees the machine that joined, and closes the window. The PIN lives in the state of this component only:
// never in storage, never in a later status, gone on close, expiry and reload.

const NOW = 1_800_000_000;
const OPENED = { ok: true, pin: '0427', minutes: 15, expiresAt: NOW + 900, addresses: ['192.168.1.20:47921', 'midgard2.local:47921'] };
const CANDIDATE = { id: 'c1', name: 'mac-m2', hostname: 'mac-m2.local', address: '192.168.1.30:50001', connected: true, status: 'pending' };
const CANDIDATE_ROW = { id: 'c1', name: 'mac-m2', hostname: 'mac-m2.local', observedIp: '192.168.1.30:50001', uuid: '0b8a7a52-7f0d-4f0e-8a56-2f0d3a1c9e11', identityPublicKey: 'AAAA', random: 'BBBB', code: 'QQDN-Y0E7-Y645-8SKD', rebind: false, problems: [], source: 'introduction' };

afterEach(() => {
  vi.restoreAllMocks();
});

interface FakeApi extends AllowApi {
  calls: string[];
  elevate: Mock<() => Promise<void>>;
}

/** A module backend: `status` is what each GET /introduction answers (one entry per read, the last repeats); `open` and `close` are the answers of the two sensitive routes (an Error is thrown). */
function fakeApi(o: { status?: unknown[]; open?: unknown | Error; close?: unknown | Error } = {}): FakeApi {
  const calls: string[] = [];
  const statuses = [...(o.status ?? [{ ok: true, open: false }])];
  const next = (): unknown => (statuses.length > 1 ? statuses.shift() : statuses[0]);
  const answer = (v: unknown): unknown => {
    if (v instanceof Error) {
      throw v;
    }
    return v;
  };
  return {
    calls,
    elevate: vi.fn(async () => undefined),
    get: async (path: string) => {
      calls.push(`GET ${path}`);
      // The row of the machine that joined (the approval has its own tests: AddMachineApprove.test.tsx).
      if (path === '/introduction/candidates') {
        return { candidates: [CANDIDATE_ROW], count: 1 };
      }
      return answer(next());
    },
    post: async (path: string) => {
      calls.push(`POST ${path}`);
      if (path === '/introduction') {
        // Opening again after a close: the daemon now says open.
        if (calls.includes('POST /introduction/close')) {
          statuses.splice(0, statuses.length, openStatus());
        }
        return answer(o.open ?? OPENED);
      }
      // Like the daemon: once closed, every later read says closed.
      const closed = o.close ?? { ok: true, open: false, closedBecause: 'closed', failures: 0 };
      if (!(closed instanceof Error)) {
        statuses.splice(0, statuses.length, closed);
      }
      return answer(closed);
    },
  } as never;
}

const openStatus = (extra: Record<string, unknown> = {}) => ({ ok: true, open: true, expiresAt: NOW + 900, failures: 0, ...extra });

function mount(api: FakeApi, pollMs = 20) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  return render(<AddMachinePanel api={api} pollMs={pollMs} />);
}

describe('AddMachinePanel: closed window', () => {
  it('says what it is for and offers one button; nothing is asked of the daemon but a read', async () => {
    const api = fakeApi();
    mount(api);
    expect(await screen.findByRole('button', { name: 'Open acceptance window' })).toBeInTheDocument();
    expect(screen.getByText(/type the PIN on the new machine/i)).toBeInTheDocument();
    expect(api.elevate).not.toHaveBeenCalled();
    expect(api.calls).toEqual(['GET /introduction']);
  });

  it('after 3 wrong PINs it says so and what to do, with a button to open a new window', async () => {
    mount(fakeApi({ status: [{ ok: true, open: false, closedBecause: 'failure-cap', failures: 3 }] }));
    expect(await screen.findByText('Closed after 3 wrong PINs. Open a new window to try again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open a new window' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open acceptance window' })).toBeNull();
  });

  it('an expired window says it expired and offers a new one', async () => {
    mount(fakeApi({ status: [{ ok: true, open: false, closedBecause: 'timeout', failures: 0 }] }));
    expect(await screen.findByText(/The window expired/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open a new window' })).toBeInTheDocument();
  });
});

describe('AddMachinePanel: opening', () => {
  it('asks the app-core PIN, opens the window, shows the PIN large and in monospace with the time left, and the exact command per address', async () => {
    const api = fakeApi({ status: [{ ok: true, open: false }, openStatus()] });
    const user = userEvent.setup();
    mount(api);
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    const pin = await screen.findByText('0427');
    expect(api.elevate).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/closes in 15 min/i)).toBeInTheDocument();
    expect(screen.getByText(/one use/i)).toBeInTheDocument();
    expect(screen.getByText(/3 wrong PINs/)).toBeInTheDocument();
    expect(screen.getByText('machine join --via 192.168.1.20:47921')).toBeInTheDocument();
    expect(screen.getByText('machine join --via midgard2.local:47921')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close window' })).toBeInTheDocument();
  });

  it('says that the PIN is shown once, and that no passphrase is involved (the window grants no right)', async () => {
    const user = userEvent.setup();
    mount(fakeApi({ status: [{ ok: true, open: false }, openStatus()] }));
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    await screen.findByText('0427');
    expect(screen.getByText(/shown only once/i)).toBeInTheDocument();
    expect(screen.getByText(/you approve the machine after it joins/i)).toBeInTheDocument();
  });

  it('a refusal of the module is shown with its own sentence (cause and fix) and the button stays', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ open: new Error('this machine holds no admin key: run `machine admin invite` on a machine that does') });
    mount(api);
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    expect(await screen.findByText(/Could not open the window/)).toBeInTheDocument();
    expect(screen.getByText(/holds no admin key/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open acceptance window' })).toBeInTheDocument();
  });

  it('a cancelled app-core PIN opens nothing and says so', async () => {
    const user = userEvent.setup();
    const api = fakeApi();
    api.elevate.mockRejectedValueOnce(new Error('Sensitive action cancelled: PIN not entered'));
    mount(api);
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    expect(await screen.findByText(/PIN not entered/)).toBeInTheDocument();
    expect(api.calls).not.toContain('POST /introduction');
  });

  it('shows the address problem of the daemon instead of an empty list of commands', async () => {
    const user = userEvent.setup();
    mount(fakeApi({ open: { ...OPENED, addresses: [], addressProblem: 'no network address was found on this machine: connect it to the network' }, status: [{ ok: true, open: false }, openStatus()] }));
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    await screen.findByText('0427');
    expect(screen.getByText(/no network address was found/)).toBeInTheDocument();
  });
});

describe('AddMachinePanel: the PIN is not kept', () => {
  it('Close window closes it, and the PIN is gone from the page, with the reason and a way to open a new one', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ status: [{ ok: true, open: false }, openStatus()] });
    const view = mount(api);
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    await screen.findByText('0427');
    await user.click(screen.getByRole('button', { name: 'Close window' }));
    expect(await screen.findByText(/The window was closed/)).toBeInTheDocument();
    expect(api.calls).toContain('POST /introduction/close');
    expect(view.container.textContent).not.toContain('0427');
    expect(screen.getByRole('button', { name: 'Open a new window' })).toBeInTheDocument();
  });

  it('the PIN goes when the daemon says the window closed (3 wrong PINs), without a click', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ status: [{ ok: true, open: false }, openStatus(), { ok: true, open: false, closedBecause: 'failure-cap', failures: 3 }] });
    const view = mount(api);
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    await screen.findByText('0427');
    expect(await screen.findByText('Closed after 3 wrong PINs. Open a new window to try again.')).toBeInTheDocument();
    expect(view.container.textContent).not.toContain('0427');
  });

  it('the PIN goes at the expiry time, even before the daemon is asked again', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ status: [{ ok: true, open: false }, openStatus()] });
    const view = mount(api, 10);
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    await screen.findByText('0427');
    // The page learns of the expiry from its own poll tick: the wait leaves room for a busy full-suite run (this line timed out once at the default 1 s, passes alone).
    vi.spyOn(Date, 'now').mockReturnValue((NOW + 901) * 1000);
    expect(await screen.findByText(/The window expired/, undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(view.container.textContent).not.toContain('0427');
    // The daemon keeps answering "open" (a read already on its way, another clock): the page stays closed, it never shows an open window past its expiry.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByText(/The window expired/)).toBeInTheDocument();
    expect(screen.queryByText(/A window is open/)).toBeNull();
  });

  it('is never written to localStorage, sessionStorage or the address bar', async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    mount(fakeApi({ status: [{ ok: true, open: false }, openStatus()] }));
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    await screen.findByText('0427');
    expect(setItem).not.toHaveBeenCalled();
    expect(window.location.href).not.toContain('0427');
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('0427');
  });

  it('after a reload (a new mount) an open window shows no PIN, only its time left, with Close window and Open a new window', async () => {
    const view = mount(fakeApi({ status: [openStatus()] }));
    expect(await screen.findByText(/A window is open/)).toBeInTheDocument();
    expect(screen.getByText(/closes in 15 min/i)).toBeInTheDocument();
    expect(screen.getByText(/PIN is shown only once/i)).toBeInTheDocument();
    expect(view.container.textContent).not.toMatch(/\b\d{4}\b/);
    expect(screen.getByRole('button', { name: 'Close window' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open a new window' })).toBeInTheDocument();
  });

  it('Open a new window on a window already open closes it, then opens another one and shows its PIN', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ status: [openStatus(), openStatus()], open: { ...OPENED, pin: '9081' } });
    mount(api);
    await user.click(await screen.findByRole('button', { name: 'Open a new window' }));
    expect(await screen.findByText('9081')).toBeInTheDocument();
    const posts = api.calls.filter((c) => c.startsWith('POST'));
    expect(posts).toEqual(['POST /introduction/close', 'POST /introduction']);
  });
});

describe('AddMachinePanel: the machine that joined', () => {
  it('names it with its address, says the security code appears on both machines after the signature, and that nothing is approved yet (approving is in AddMachineApprove.test.tsx)', async () => {
    const user = userEvent.setup();
    mount(fakeApi({ status: [{ ok: true, open: false }, openStatus({ candidate: CANDIDATE })] }));
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    const joined = await screen.findByRole('region', { name: 'mac-m2 joined' });
    expect(within(joined).getByText(/192\.168\.1\.30:50001/)).toBeInTheDocument();
    expect(within(joined).getByText(/a security code appears here and on mac-m2/i)).toBeInTheDocument();
    expect(within(joined).getByText(/not approved yet/i)).toBeInTheDocument();
  });

  it('a candidate that is no longer connected says so and what to do', async () => {
    mount(fakeApi({ status: [openStatus({ candidate: { ...CANDIDATE, connected: false } })] }));
    const joined = await screen.findByRole('region', { name: 'mac-m2 joined' });
    expect(within(joined).getByText(/connection ended/i)).toBeInTheDocument();
    expect(within(joined).getByText(/same PIN/i)).toBeInTheDocument();
    expect(joined.textContent).not.toContain('`');
    expect(within(joined).getByText('machine join --via <address>')).toBeVisible();
  });

  it('a status read that fails says so with the cause and keeps the PIN of the window this page just opened (the window is not known to be closed)', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ status: [{ ok: true, open: false }, new Error('the daemon of this machine does not answer: start it with `machine daemon`')] });
    mount(api);
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    expect(await screen.findByText(/Could not read the state of the window/)).toBeInTheDocument();
    expect(screen.getByText('0427')).toBeInTheDocument();
  });
});

describe('AddMachinePanel: the Copy action of the join command', () => {
  it('Copy comes after the command it copies (beside it), and copies that command', async () => {
    const user = userEvent.setup();
    mount(fakeApi({ open: OPENED, status: [{ ok: true, open: false }, openStatus()] }));
    await user.click(await screen.findByRole('button', { name: 'Open acceptance window' }));
    const command = await screen.findByText('machine join --via 192.168.1.20:47921');
    const copy = screen.getByRole('button', { name: 'Copy command for 192.168.1.20:47921' });
    // eslint-disable-next-line no-bitwise
    expect(command.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await userEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith('machine join --via 192.168.1.20:47921');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    // One Copy per command (CodeBlock copyPlacement end).
    expect(screen.getAllByRole('button', { name: /^Cop/ })).toHaveLength(2);
  });
});
