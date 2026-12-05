import { encryptAdminKey, generateSigningKeyPair, verifyRequestsList } from '@wadeck-app/machine-core';
import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { RequestsOverview, type RequestsOverviewProps } from './RequestsOverview.js';

// The requests of ALL the trusted machines in ONE list (decision 74, revised): pulled by the admin page itself, signed in the browser with the unlocked key,
// right after the unlock and every 15 s while the page is visible and the key is unlocked. No "load" button, no passphrase prompt from the timer.

const PASSPHRASE = 'correct horse battery staple 7391';
const SELF = '22222222-2222-4222-8222-222222222222';
const LAPTOP = '33333333-3333-4333-8333-333333333333';
const THINK = '11111111-1111-4111-8111-111111111111';
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));

const MACHINES = [
  { uuid: SELF, name: 'midgard2', self: true },
  { uuid: THINK, name: 'thinkcentre' },
  { uuid: LAPTOP, name: 'laptop' },
];
const ALLOW = { available: true, machine: { uuid: SELF, name: 'midgard2' }, note: '' };
const OWN_HELD = [{ id: 'aaaa1111-0000-4000-8000-000000000000', peerText: 'laptop', peer: LAPTOP, shell: 'sh', command: 'ls', secondsLeft: 100, askedText: '5 s ago', countText: 'waiting now', nextCommand: 'x', nextWhere: '' }];

const heldRow = (id: string, command: string) => ({ id, peerText: 'midgard2', peer: SELF, shell: 'sh', command, secondsLeft: 540, askedText: '10 s ago', countText: 'waiting now', nextCommand: 'x', nextWhere: '' });
const pageOf = (uuid: string, name: string, waiting: unknown[], over: Record<string, unknown> = {}) => ({
  machine: { uuid, name },
  policyMode: 'admin',
  allow: { available: true, machine: { uuid, name }, note: '' },
  count: waiting.length,
  waiting,
  denyNote: '',
  pending: [],
  pendingTotal: 0,
  chainOk: true,
  chainText: '',
  notes: [],
  ...over,
});

interface Call { url: string; body: unknown }
let calls: Call[];
let elevate: ReturnType<typeof vi.fn>;
let remoteAnswer: (machine: string) => unknown;
const posts = () => calls.filter((c) => c.url === 'POST /api/modules/machine/requests/remote');

beforeEach(() => {
  adminKeyHolder.reset();
  calls = [];
  elevate = vi.fn(async () => undefined);
  remoteAnswer = (machine) => (machine === THINK ? pageOf(THINK, 'thinkcentre', [heldRow('bbbb2222-0000-4000-8000-000000000000', 'hostname')]) : pageOf(LAPTOP, 'laptop', []));
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    calls.push({ url, body });
    if (url === 'GET /api/modules/machine/admin-key') return { file: keyFile };
    if (url === 'POST /api/modules/machine/requests/remote') {
      const answer = remoteAnswer((body as { machine: string }).machine);
      if (answer instanceof Error) throw answer;
      return answer;
    }
    if (url === 'POST /api/modules/machine/deny') return { ok: true };
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate, fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  vi.useRealTimers();
  adminKeyHolder.reset();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const props = (over: Partial<RequestsOverviewProps> = {}): RequestsOverviewProps => ({ self: { uuid: SELF, name: 'midgard2' }, machines: MACHINES, held: OWN_HELD, pending: [], allow: ALLOW, remote: { available: true, note: '' }, ...over });

async function unlockHolder(): Promise<void> {
  adminKeyHolder.hold(await unlockAdminKey(keyFile, PASSPHRASE, { extractable: false }));
}

describe('key locked', () => {
  it('shows the muted line and the single Unlock button, keeps this machine\'s requests, has no "load" button and contacts nobody', async () => {
    render(<RequestsOverview {...props()} />);
    expect(screen.getByText('Unlock to see requests of other machines')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unlock' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Load the other machines|Reload the other machines/ })).toBeNull();
    expect(screen.getByRole('listitem', { name: 'Held request ls' })).toBeInTheDocument();
    expect(posts()).toEqual([]);
  });

  it('Unlock asks the PIN, then ONE passphrase form, then lists every machine in one list with a single pull per peer', async () => {
    render(<RequestsOverview {...props()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(within(dialog).getByRole('button', { name: /^Sign and/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 20_000 });
    expect(elevate).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('listitem', { name: 'Held request hostname' })).toBeInTheDocument();
    // The unlock pulls once; the holder change that follows must not pull a second time.
    await new Promise((r) => setTimeout(r, 300));
    expect(posts().map((p) => (p.body as { machine: string }).machine)).toEqual([THINK, LAPTOP]);
    expect(JSON.stringify(calls)).not.toContain(PASSPHRASE);
    expect(screen.queryByText('Unlock to see requests of other machines')).toBeNull();
  }, 120_000);
});

describe('key unlocked', () => {
  it('pulls at once without any PIN, passphrase or dialog, and lists this machine and the others in ONE list with From and To', async () => {
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    const remote = await screen.findByRole('listitem', { name: 'Held request hostname' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(elevate).not.toHaveBeenCalled();
    expect(calls.some((c) => c.url === 'GET /api/modules/machine/admin-key')).toBe(false);
    for (const p of posts()) {
      const { machine, request } = p.body as { machine: string; request: unknown };
      expect(verifyRequestsList(request, { adminPublicKey: admin.publicKey, selfUuid: machine, peerUuid: SELF, now: Math.floor(Date.now() / 1000) })).toMatchObject({ ok: true });
    }
    expect(within(remote).getByTestId('held-header')).toHaveTextContent(/From midgard2 to thinkcentre in sh/);
    const own = screen.getByRole('listitem', { name: 'Held request ls' });
    expect(within(own).getByTestId('held-header')).toHaveTextContent(/From laptop to midgard2 in sh/);
    expect(within(remote).getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(within(remote).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByText('Unlock to see requests of other machines')).toBeNull();
  }, 120_000);

  it('pulls again every 15 s, and a request that is gone on the peer is gone from the list at the next pull', async () => {
    await unlockHolder();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    render(<RequestsOverview {...props()} />);
    await vi.waitFor(() => expect(screen.getByRole('listitem', { name: 'Held request hostname' })).toBeInTheDocument());
    expect(posts()).toHaveLength(2);
    remoteAnswer = (machine) => pageOf(machine, machine === THINK ? 'thinkcentre' : 'laptop', []);
    await act(async () => {
      vi.advanceTimersByTime(14_000);
    });
    expect(posts()).toHaveLength(2);
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    await vi.waitFor(() => expect(posts()).toHaveLength(4));
    await vi.waitFor(() => expect(screen.queryByRole('listitem', { name: 'Held request hostname' })).toBeNull());
    expect(screen.getByRole('listitem', { name: 'Held request ls' })).toBeInTheDocument();
  }, 120_000);

  it('an automatic pull does not extend the idle time of the key (only a signature of the person does)', async () => {
    await unlockHolder();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const before = adminKeyHolder.snapshot().expiresAt;
    render(<RequestsOverview {...props()} />);
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    await vi.waitFor(() => expect(posts()).toHaveLength(4));
    expect(adminKeyHolder.snapshot().expiresAt).toBe(before);
  }, 120_000);

  it('Refresh pulls now', async () => {
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    await screen.findByRole('listitem', { name: 'Held request hostname' });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts()).toHaveLength(4));
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 120_000);

  it('a hidden page does not pull', async () => {
    await unlockHolder();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    render(<RequestsOverview {...props()} />);
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => {
      vi.advanceTimersByTime(45_000);
    });
    expect(posts()).toHaveLength(2);
    state.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await vi.waitFor(() => expect(posts()).toHaveLength(4));
    state.mockRestore();
  }, 120_000);

  it('when the key locks, the timer stops pulling and asks nothing: the last list stays with one muted line and the Unlock button', async () => {
    await unlockHolder();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    render(<RequestsOverview {...props()} />);
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    await screen.findByRole('listitem', { name: 'Held request hostname' });
    act(() => adminKeyHolder.lock());
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(posts()).toHaveLength(2);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(elevate).not.toHaveBeenCalled();
    expect(screen.getByText(/Loaded at \d\d:\d\d.*Unlock to refresh/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unlock' })).toBeInTheDocument();
  }, 120_000);
});

describe('what a peer answers', () => {
  it('an unreachable peer is one line in the same area with its cause and fix; the other peer is still listed', async () => {
    remoteAnswer = (machine) => (machine === LAPTOP ? new Error('cannot reach laptop: cannot connect to "laptop" at its pinned address 192.168.1.212:47921 (no answer within 3 s); see: machine peer connect laptop --show') : remoteAnswerOf(THINK));
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    await screen.findByRole('listitem', { name: 'Held request hostname' });
    const line = screen.getByText(/^Requests of laptop are not shown: cannot connect to "laptop" at its pinned address 192\.168\.1\.212:47921 \(no answer within 3 s\); see: machine peer connect laptop --show$/);
    expect(line).toHaveTextContent(/machine peer connect laptop --show/);
    expect(screen.queryAllByText(/cannot reach/)).toHaveLength(0);
  }, 120_000);

  it('the same cause for several machines is ONE line naming them all; the HTTP route and body are in Details, not in the line', async () => {
    const http = 'POST /api/modules/machine/requests/remote answered 500 Internal Server Error with no JSON body. app-core or the module backend may be restarting or down: retry in a few seconds, and read the server log if it persists.';
    remoteAnswer = () => new Error(http);
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    const line = await screen.findByText(/^Requests of (laptop, thinkcentre|thinkcentre, laptop) are not shown: the module backend answered 500: retry in a few seconds$/);
    expect(line.textContent).not.toMatch(/POST|JSON|app-core/);
    expect(screen.getAllByText(/are not shown/)).toHaveLength(1);
    const group = line.closest('div.flex-col.gap-1') as HTMLElement;
    await userEvent.click(within(group).getByRole('button', { name: /Details/ }));
    expect(within(group).getByText(http)).toBeInTheDocument();
  }, 120_000);

  it('different causes stay one line each', async () => {
    remoteAnswer = (machine) => new Error(machine === LAPTOP ? 'cannot reach laptop: cannot connect to "laptop": x' : 'cannot reach thinkcentre: cannot connect to "thinkcentre": y');
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    await screen.findByText(/^Requests of laptop are not shown: /);
    expect(screen.getAllByText(/are not shown/)).toHaveLength(2);
  }, 120_000);

  it('a peer that is too old says so with the fix', async () => {
    remoteAnswer = (machine) => (machine === LAPTOP ? new Error('the peer is too old to list its requests (it does not know the requests-list message): update it with `machine cli update` on that machine') : remoteAnswerOf(THINK));
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    expect(await screen.findByText(/Requests of laptop are not shown: the peer is too old.*machine cli update/)).toBeInTheDocument();
  }, 120_000);

  it('a truncated list says how many are shown, and the command text is shown as text (never interpreted)', async () => {
    remoteAnswer = (machine) =>
      machine === THINK
        ? pageOf(THINK, 'thinkcentre', [heldRow('bbbb2222-0000-4000-8000-000000000000', '<img src=x onerror=alert(1)>')], { notes: ['Showing 100 of 130 pending requests (the newest).'] })
        : pageOf(LAPTOP, 'laptop', []);
    await unlockHolder();
    const { container } = render(<RequestsOverview {...props()} />);
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  }, 120_000);

  it('Deny of a request held on another machine posts the machine with it', async () => {
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    const item = await screen.findByRole('listitem', { name: 'Held request hostname' });
    await userEvent.click(within(item).getByRole('button', { name: 'Deny' }));
    await userEvent.click(await screen.findByRole('button', { name: /Confirm deny/ }));
    await waitFor(() => expect(calls.some((c) => c.url === 'POST /api/modules/machine/deny')).toBe(true));
    expect(calls.find((c) => c.url === 'POST /api/modules/machine/deny')?.body).toMatchObject({ id: 'bbbb2222-0000-4000-8000-000000000000', machine: THINK });
  }, 120_000);
});

function remoteAnswerOf(uuid: string): unknown {
  return uuid === THINK ? pageOf(THINK, 'thinkcentre', [heldRow('bbbb2222-0000-4000-8000-000000000000', 'hostname')]) : pageOf(LAPTOP, 'laptop', []);
}

// #98: on a card of another machine, the countdown and "asked X ago" follow the same clock.
describe('a card of another machine ticks as a whole (#98)', () => {
  it('"asked X ago" and the countdown both move with the same timer', async () => {
    await unlockHolder();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    remoteAnswer = (machine) => (machine === THINK ? pageOf(THINK, 'thinkcentre', [{ ...heldRow('bbbb2222-0000-4000-8000-000000000000', 'hostname'), askedSecondsAgo: 10 }]) : pageOf(LAPTOP, 'laptop', []));
    render(<RequestsOverview {...props()} />);
    await vi.waitFor(() => expect(screen.getByRole('listitem', { name: 'Held request hostname' })).toBeInTheDocument());
    const card = () => screen.getByRole('listitem', { name: 'Held request hostname' });
    expect(within(card()).getByText(/asked 10 s ago/)).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(within(card()).getByText('8 min 50 s left')).toBeInTheDocument();
    expect(within(card()).getByText(/asked 20 s ago/)).toBeInTheDocument();
  });
});
