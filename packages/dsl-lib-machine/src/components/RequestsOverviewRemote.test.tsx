import { encryptAdminKey, generateSigningKeyPair, keyId, verifyRequestsList } from '@wadeck-app/machine-core';
import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AbExperiments } from '@wadeck-app/dsl-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { RequestsOverview, type RequestsOverviewProps } from './RequestsOverview.js';
import { describedTip } from '../testTooltip.js';

// The requests of ALL the trusted machines in ONE list (decision 74, revised): pulled by the admin page itself, signed in the browser with the unlocked key,
// right after the unlock and every 15 s while the page is visible and the key is unlocked. No "load" button, no passphrase prompt from the timer.
// With the key LOCKED the page pulls with the unsigned `requests-peek` (D-requests-peek, route /requests/peek): no unlock line, no passphrase, the peer decides.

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
let peekAnswer: (machine: string) => unknown;
const posts = () => calls.filter((c) => c.url === 'POST /api/modules/machine/requests/remote');
const peeks = () => calls.filter((c) => c.url === 'POST /api/modules/machine/requests/peek');

beforeEach(() => {
  adminKeyHolder.reset();
  calls = [];
  elevate = vi.fn(async () => undefined);
  remoteAnswer = (machine) => (machine === THINK ? pageOf(THINK, 'thinkcentre', [heldRow('bbbb2222-0000-4000-8000-000000000000', 'hostname')]) : pageOf(LAPTOP, 'laptop', []));
  peekAnswer = remoteAnswer;
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    calls.push({ url, body });
    if (url === 'GET /api/modules/machine/admin-key') return { file: keyFile };
    if (url === 'POST /api/modules/machine/requests/remote') {
      const answer = remoteAnswer((body as { machine: string }).machine);
      if (answer instanceof Error) throw answer;
      return answer;
    }
    if (url === 'POST /api/modules/machine/requests/peek') {
      const answer = peekAnswer((body as { machine: string }).machine);
      if (answer instanceof Error) throw answer;
      return answer;
    }
    // The context of an Allow of a request held on thinkcentre: what the page needs before it asks for the passphrase.
    if (url === `GET /api/modules/machine/allow/${THINK}`) return { ok: true, target: { uuid: THINK, name: 'thinkcentre', identityPublicKey: generateSigningKeyPair().publicKey }, toSelf: false, policyMode: 'admin', adminKeyId: keyId(admin.publicKey), adminPublicKey: admin.publicKey, current: null, source: 'the last one signed here', delivery: 'inbox', noticeRecipients: { selfUuid: SELF, current: null } };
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

// What a user SEES matching a pattern: not the sr-only copy a dsl-ui tooltip keeps in the page (the time of the last read is the tooltip of Refresh).
const visibleMatches = (re: RegExp): string[] => screen.queryAllByText(re).filter((e) => e.closest('[role="tooltip"]') === null).map((e) => e.textContent ?? '');

describe('key locked (requests-peek: no admin key, no passphrase)', () => {
  it('lists the other machines at once with the unsigned peek, shows NO unlock line, asks nothing and keeps this machine\'s requests', async () => {
    render(<RequestsOverview {...props()} />);
    await findRow('hostname');
    expect(rowOf('ls')).toBeDefined();
    expect(screen.queryByText(/Unlock to see requests of other machines|Unlock to refresh/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(elevate).not.toHaveBeenCalled();
    expect(calls.some((c) => c.url === 'GET /api/modules/machine/admin-key')).toBe(false);
    // Only the machine and the limit go out: nothing is signed.
    expect(peeks().map((p) => p.body)).toEqual([
      { machine: THINK, limit: 50 },
      { machine: LAPTOP, limit: 50 },
    ]);
    expect(posts()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    // The steady state has no line: the time of the last read is the tooltip of the Refresh button.
    expect(visibleMatches(/Updated|Reading |slow to answer/)).toEqual([]);
    expect(describedTip(screen.getByRole('button', { name: 'Refresh' }))).toMatch(/^Updated \d\d:\d\d:\d\d$/);
  });

  it('pulls again every 15 s with the peek while the key stays locked, and a request gone on the peer is gone at the next pull', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    render(<RequestsOverview {...props()} />);
    await vi.waitFor(() => expect(rowOf('hostname')).toBeDefined());
    expect(peeks()).toHaveLength(2);
    peekAnswer = (machine) => pageOf(machine, machine === THINK ? 'thinkcentre' : 'laptop', []);
    await act(async () => {
      vi.advanceTimersByTime(14_000);
    });
    expect(peeks()).toHaveLength(2);
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    await vi.waitFor(() => expect(peeks()).toHaveLength(4));
    await vi.waitFor(() => expect(rowOf('hostname')).toBeUndefined());
    expect(posts()).toEqual([]);
    expect(elevate).not.toHaveBeenCalled();
  });

  it('Refresh pulls now with the peek', async () => {
    render(<RequestsOverview {...props()} />);
    await findRow('hostname');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(peeks()).toHaveLength(4));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Allow still needs the key: it asks for the passphrase and signs nothing; nothing is posted to /allow', async () => {
    render(<RequestsOverview {...props()} />);
    const item = await findRow('hostname');
    await userEvent.click(within(item).getByRole('button', { name: 'Allow' }));
    expect(await screen.findByLabelText('Admin passphrase')).toBeInTheDocument();
    expect(calls.some((c) => c.url === 'POST /api/modules/machine/allow')).toBe(false);
  });

  it('Deny of a request held elsewhere needs no key (it restricts): it posts the machine with the id', async () => {
    render(<RequestsOverview {...props()} />);
    const item = await findRow('hostname');
    await userEvent.click(within(item).getByRole('button', { name: 'Deny' }));
    await userEvent.click(await screen.findByRole('button', { name: /Confirm deny/ }));
    await waitFor(() => expect(calls.some((c) => c.url === 'POST /api/modules/machine/deny')).toBe(true));
    expect(calls.find((c) => c.url === 'POST /api/modules/machine/deny')?.body).toMatchObject({ id: 'bbbb2222-0000-4000-8000-000000000000', machine: THINK });
  });

  it('a peer that does not list this machine says so with the fix (from the peer), and the Unlock button then offers the signed list; the passphrase form pulls with the signature', async () => {
    peekAnswer = (machine) => (machine === LAPTOP ? new Error('laptop does not list you as a recipient of its request notices, so you may not read its requests without the admin key: add this machine with `machine admin notify-to <machines>` on the admin machine, or unlock the admin key to list them with a signed request') : remoteAnswerOf(THINK));
    render(<RequestsOverview {...props()} />);
    expect(await screen.findByText('laptop asks for the admin key: its requests are not shown.')).toBeInTheDocument();
    // The fix (a command) is in the Details of the alert, not in its line.
    expect(screen.queryByText(/machine admin notify-to/)).toBeNull();
    await findRow('hostname');
    await userEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(within(dialog).getByRole('button', { name: /^Sign and/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 20_000 });
    expect(elevate).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(posts().map((p) => (p.body as { machine: string }).machine)).toEqual([THINK, LAPTOP]));
    expect(JSON.stringify(calls)).not.toContain(PASSPHRASE);
    expect(screen.queryByText(/Unlock to see requests of other machines/)).toBeNull();
  }, 120_000);

  it('the first read says what it reads and from whom, drops the peers as they answer, and names the one still awaited when it is slow', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let release: (v: unknown) => void = () => undefined;
    const slow = new Promise((resolve) => { release = resolve; });
    peekAnswer = (machine) => (machine === LAPTOP ? (slow as never) : remoteAnswerOf(THINK));
    render(<RequestsOverview {...props()} />);
    // Both are asked: the line names both, with what is read.
    expect(screen.getByText('Reading thinkcentre and laptop...')).toBeInTheDocument();
    // thinkcentre answered, laptop did not: only laptop is awaited.
    await vi.waitFor(() => expect(screen.getByText('Reading laptop...')).toBeInTheDocument());
    await act(async () => {
      vi.advanceTimersByTime(6_000);
    });
    expect(screen.getByText('laptop is slow to answer.')).toBeInTheDocument();
    expect(screen.queryByText(/Asking the other machines/)).toBeNull();
    release(pageOf(LAPTOP, 'laptop', []));
    await vi.waitFor(() => expect(visibleMatches(/slow to answer|Reading /)).toEqual([]));
    expect(describedTip(screen.getByRole('button', { name: 'Refresh' }))).toMatch(/^Updated \d\d:\d\d:\d\d$/);
    expect(visibleMatches(/slow to answer|Updated/)).toEqual([]);
  });

  it('beyond 3 other machines the line counts them instead of naming them', async () => {
    const many = ['p1', 'p2', 'p3', 'p4'].map((n, i) => ({ uuid: `0000000${i}-0000-4000-8000-000000000000`, name: n }));
    peekAnswer = () => new Promise(() => undefined) as never;
    render(<RequestsOverview {...props({ machines: [{ uuid: SELF, name: 'midgard2', self: true }, ...many] })} />);
    expect(screen.getByText('Reading 4 machines...')).toBeInTheDocument();
  });

  it('while the person waits for the other machines, Refresh shows a visible loading state (label Refreshing... and aria-busy), not just a grey button; the first read of the page names the machines instead', async () => {
    peekAnswer = () => new Promise(() => undefined) as never;
    render(<RequestsOverview {...props()} />);
    expect(screen.getByText('Reading thinkcentre and laptop...')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    await act(async () => {
      screen.getByRole('button', { name: 'Refresh' }).click();
    });
    expect(screen.getByRole('button', { name: 'Refreshing...' })).toHaveAttribute('aria-busy', 'true');
  });

  it('the timer\'s own pull never disables Refresh, and Refresh starts a pull of its own while the timer\'s waits for a slow machine', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    render(<RequestsOverview {...props()} />);
    await vi.waitFor(() => expect(rowOf('hostname')).toBeDefined());
    await vi.waitFor(() => expect(screen.queryByText(/Reading /)).toBeNull());
    expect(peeks()).toHaveLength(2);
    // The next tick of the timer waits on a laptop that does not answer.
    const held: Array<(v: unknown) => void> = [];
    peekAnswer = (machine) => (machine === LAPTOP ? (new Promise((resolve) => held.push(resolve)) as never) : remoteAnswerOf(THINK));
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    await vi.waitFor(() => expect(peeks()).toHaveLength(4));
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    await act(async () => {
      screen.getByRole('button', { name: 'Refresh' }).click();
    });
    // The person's pull is not refused: it asks both machines again, and its button shows the wait.
    await vi.waitFor(() => expect(peeks()).toHaveLength(6));
    expect(screen.getByRole('button', { name: 'Refreshing...' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => {
      for (const release of held) release(pageOf(LAPTOP, 'laptop', []));
    });
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
  });

  it('a machine that answers is listed at once: its rows do not wait for the slowest one', async () => {
    let release: (v: unknown) => void = () => undefined;
    peekAnswer = (machine) => (machine === LAPTOP ? (new Promise((resolve) => { release = resolve; }) as never) : remoteAnswerOf(THINK));
    render(<RequestsOverview {...props()} />);
    await findRow('hostname');
    // Laptop is still awaited and named; the page is not blocked.
    expect(screen.getByText('Reading laptop...')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    release(pageOf(LAPTOP, 'laptop', []));
    await waitFor(() => expect(screen.queryByText(/Reading /)).toBeNull());
  });

  it('the last answer of a machine is kept while a later pull does not ask it', async () => {
    const OFFLINE = [{ uuid: SELF, name: 'midgard2', self: true }, { uuid: THINK, name: 'thinkcentre' }, { uuid: LAPTOP, name: 'laptop', reachableState: 'not-direct', reachable: 'not reachable' }];
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    render(<RequestsOverview {...props({ machines: OFFLINE })} />);
    await vi.waitFor(() => expect(rowOf('hostname')).toBeDefined());
    // The timer does not dial the offline laptop (the first pull of the page may, nothing is known of its answer yet), and says so.
    const before = peeks().filter((p) => (p.body as { machine: string }).machine === LAPTOP).length;
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    await vi.waitFor(() => expect(peeks().filter((p) => (p.body as { machine: string }).machine === THINK)).toHaveLength(2));
    expect(peeks().filter((p) => (p.body as { machine: string }).machine === LAPTOP)).toHaveLength(before);
    expect(screen.getByText('laptop is offline, not asked automatically: Refresh tries it.')).toBeInTheDocument();
    // thinkcentre stays listed, and Refresh asks the offline laptop anyway.
    expect(rowOf('hostname')).toBeDefined();
    await act(async () => {
      screen.getByRole('button', { name: 'Refresh' }).click();
    });
    await vi.waitFor(() => expect(peeks().filter((p) => (p.body as { machine: string }).machine === LAPTOP)).toHaveLength(before + 1));
    await vi.waitFor(() => expect(screen.queryByText(/offline, not asked/)).toBeNull());
  });

  it('the timer never opens the PIN dialog: while the PIN was not given it holds back, says "PIN needed" and the button asks it', async () => {
    peekAnswer = () => new Error('Sensitive action cancelled: PIN not entered');
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    render(<RequestsOverview {...props()} />);
    expect(await screen.findByText(/^PIN needed:/)).toBeInTheDocument();
    expect(peeks()).toHaveLength(2);
    await act(async () => {
      vi.advanceTimersByTime(45_000);
    });
    expect(peeks()).toHaveLength(2);
    expect(elevate).not.toHaveBeenCalled();
    peekAnswer = remoteAnswerOf;
    await act(async () => {
      screen.getByRole('button', { name: 'Enter PIN' }).click();
    });
    await vi.waitFor(() => expect(peeks()).toHaveLength(4));
    expect(elevate).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(screen.queryByText(/^PIN needed:/)).toBeNull());
  });

  it('a machine alone has no wait line about the others', async () => {
    render(<RequestsOverview {...props({ machines: [{ uuid: SELF, name: 'midgard2', self: true }] })} />);
    expect(screen.queryByText(/Reading |slow to answer|Updated \d/)).toBeNull();
    // No other machine: no Refresh button, so no time to tell.
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });

  it('the passphrase dialog closes once the key is unlocked and signed: a peer that answers slowly is waited for on the page (what is read, from whom, the previous result dated), not in the dialog', async () => {
    peekAnswer = (machine) => (machine === LAPTOP ? new Error('laptop does not list you as a recipient of its request notices: unlock the admin key to list them with a signed request') : remoteAnswerOf(THINK));
    render(<RequestsOverview {...props()} />);
    await screen.findByText('laptop asks for the admin key: its requests are not shown.');
    await userEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    // The first peer never answers until released: the whole pull is then pending.
    let release: (v: unknown) => void = () => undefined;
    const slow = new Promise((resolve) => { release = resolve; });
    remoteAnswer = () => slow as never;
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(within(dialog).getByRole('button', { name: /^Sign and/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 20_000 });
    expect(posts().length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Refreshing...' })).toBeDisabled();
    // A refresh: the reading hint only (the previous result is dated in the tooltip of Refresh).
    expect(screen.getByText('Reading thinkcentre and laptop...')).toBeInTheDocument();
    release(pageOf(THINK, 'thinkcentre', []));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    expect(screen.queryByText(/Reading /)).toBeNull();
  }, 120_000);

  it('a peer too old to know the frame is told as "update <machine>", not as an empty list', async () => {
    peekAnswer = (machine) => (machine === LAPTOP ? new Error('the peer is too old to list its requests without the admin key (it does not know the requests-peek message): update it with `machine cli update` on that machine, or unlock the admin key to list them with a signed request') : remoteAnswerOf(THINK));
    render(<RequestsOverview {...props()} />);
    expect(await screen.findByText('laptop needs an update: its requests are not shown.')).toBeInTheDocument();
    expect(screen.queryByText(/machine cli update/)).toBeNull();
  });

  it('a machine that does not hold the admin key (remote available, Allow not) still lists the others with the peek, without the old "only the admin machine" note', async () => {
    render(<RequestsOverview {...props({ allow: { available: false, machine: { uuid: SELF, name: 'midgard2' }, note: 'Only the admin machine can allow a command.' } })} />);
    await findRow('hostname');
    expect(peeks()).toHaveLength(2);
    expect(screen.queryByText(/Only the admin machine can ask/)).toBeNull();
  });
});

describe('key unlocked', () => {
  it('pulls at once without any PIN, passphrase or dialog, and lists this machine and the others in ONE list with From and To', async () => {
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    const remote = await findRow('hostname');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(elevate).not.toHaveBeenCalled();
    expect(calls.some((c) => c.url === 'GET /api/modules/machine/admin-key')).toBe(false);
    for (const p of posts()) {
      const { machine, request } = p.body as { machine: string; request: unknown };
      expect(verifyRequestsList(request, { adminPublicKey: admin.publicKey, selfUuid: machine, peerUuid: SELF, now: Math.floor(Date.now() / 1000) })).toMatchObject({ ok: true });
    }
    expect(remote).toHaveTextContent(/midgard2\s*->\s*thinkcentre/);
    const own = rowOf('ls') as HTMLElement;
    expect(own).toHaveTextContent(/laptop\s*->\s*midgard2/);
    expect(within(remote).getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(within(remote).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByText('Unlock to see requests of other machines')).toBeNull();
  }, 120_000);

  it('pulls again every 15 s, and a request that is gone on the peer is gone from the list at the next pull', async () => {
    await unlockHolder();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    render(<RequestsOverview {...props()} />);
    await vi.waitFor(() => expect(rowOf('hostname')).toBeDefined());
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
    await vi.waitFor(() => expect(rowOf('hostname')).toBeUndefined());
    expect(rowOf('ls')).toBeDefined();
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
    await findRow('hostname');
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

  it('when the key locks, the timer goes on with the peek (no signed pull, no passphrase, no dialog) and no unlock line appears', async () => {
    await unlockHolder();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    render(<RequestsOverview {...props()} />);
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    await findRow('hostname');
    act(() => adminKeyHolder.lock());
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    await vi.waitFor(() => expect(peeks().length).toBeGreaterThanOrEqual(2));
    expect(posts()).toHaveLength(2);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(elevate).not.toHaveBeenCalled();
    expect(screen.queryByText(/Unlock to refresh|Unlock to see/)).toBeNull();
  }, 120_000);
});

describe('what a peer answers', () => {
  it('an unreachable peer is one line in the same area with its cause and fix; the other peer is still listed', async () => {
    remoteAnswer = (machine) => (machine === LAPTOP ? new Error('cannot reach laptop: cannot connect to "laptop" at its pinned address 192.168.1.212:47921 (no answer within 3 s); see: machine peer connect laptop --show') : remoteAnswerOf(THINK));
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    await findRow('hostname');
    const line = screen.getByText('laptop is unreachable: its requests are not shown.');
    // No address, port, timeout or command outside the Details fold of the same alert, which holds the whole message once.
    expect(screen.queryByText(/192\.168|47921|peer connect|\b3 s\b|--show/)).toBeNull();
    expect(screen.queryAllByText(/cannot reach/)).toHaveLength(0);
    const group = line.closest('div.flex-col.gap-1') as HTMLElement;
    expect(within(group).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    await userEvent.click(within(group).getByRole('button', { name: /Details/ }));
    expect(within(group).getByText(/192\.168\.1\.212:47921.*machine peer connect laptop --show/)).toBeInTheDocument();
  }, 120_000);

  it('Retry in the alert reads the machines again', async () => {
    remoteAnswer = (machine) => (machine === LAPTOP ? new Error('cannot reach laptop: cannot connect to "laptop": x') : remoteAnswerOf(THINK));
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    await screen.findByText('laptop is unreachable: its requests are not shown.');
    const before = posts().length;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posts().length).toBeGreaterThan(before));
  }, 120_000);

  it('the same cause for several machines is ONE line naming them all; the HTTP route and body are in Details, not in the line', async () => {
    const http = 'POST /api/modules/machine/requests/remote answered 500 Internal Server Error with no JSON body. app-core or the module backend may be restarting or down: retry in a few seconds, and read the server log if it persists.';
    remoteAnswer = () => new Error(http);
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    const line = await screen.findByText(/^(laptop and thinkcentre|thinkcentre and laptop) could not be read right now: their requests are not shown\.$/);
    expect(line.textContent).not.toMatch(/POST|JSON|app-core|500/);
    expect(screen.getAllByText(/are not shown/)).toHaveLength(1);
    const group = line.closest('div.flex-col.gap-1') as HTMLElement;
    await userEvent.click(within(group).getByRole('button', { name: /Details/ }));
    expect(within(group).getByText(http)).toBeInTheDocument();
  }, 120_000);

  it('different causes stay one line each; the same cause with other addresses is one line', async () => {
    remoteAnswer = (machine) => new Error(machine === LAPTOP ? 'cannot reach laptop: cannot connect to "laptop": x' : 'the peer is too old to list its requests (it does not know the requests-list message): update it with `machine cli update` on that machine');
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    await screen.findByText('laptop is unreachable: its requests are not shown.');
    expect(screen.getByText('thinkcentre needs an update: its requests are not shown.')).toBeInTheDocument();
    expect(screen.getAllByText(/are not shown/)).toHaveLength(2);
  }, 120_000);

  it('a peer that is too old says so with the fix', async () => {
    remoteAnswer = (machine) => (machine === LAPTOP ? new Error('the peer is too old to list its requests (it does not know the requests-list message): update it with `machine cli update` on that machine') : remoteAnswerOf(THINK));
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    const line = await screen.findByText('laptop needs an update: its requests are not shown.');
    expect(screen.queryByText(/machine cli update/)).toBeNull();
    await userEvent.click(within(line.closest('div.flex-col.gap-1') as HTMLElement).getByRole('button', { name: /Details/ }));
    expect(screen.getByText(/machine cli update/)).toBeInTheDocument();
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

  it('what a machine says about its own list: a broken log and a long note are one line each with the whole text in Details; a short note stays as it is', async () => {
    const chain = 'The audit log of thinkcentre is broken at line 4: what follows is not listed. Keep a copy of it on that machine for the investigation.';
    const long = 'usage.json is corrupt (not valid JSON at /home/u/.config/machine/usage.json): the calls left are not shown until it is deleted';
    remoteAnswer = (machine) => (machine === THINK ? pageOf(THINK, 'thinkcentre', [], { chainOk: false, chainText: chain, notes: [long, 'Showing 100 of 130 pending requests (the newest).'] }) : pageOf(LAPTOP, 'laptop', []));
    await unlockHolder();
    // Variant B (the host of the shell runs no experiment): the lines of the machines are above its one table.
    render(<AbExperiments enabled={false}><RequestsOverview {...props()} /></AbExperiments>);
    const brokenLine = await screen.findByText('thinkcentre: its audit log is broken.');
    const noteLine = screen.getByText('thinkcentre reports a problem with its list.');
    expect(screen.getByText('thinkcentre: Showing 100 of 130 pending requests (the newest).')).toBeInTheDocument();
    expect(screen.queryByText(/usage\.json|Keep a copy/)).toBeNull();
    await userEvent.click(within(brokenLine.closest('div.flex-col.gap-1') as HTMLElement).getByRole('button', { name: /Details/ }));
    await userEvent.click(within(noteLine.closest('div.flex-col.gap-1') as HTMLElement).getByRole('button', { name: /Details/ }));
    expect(screen.getByText(chain)).toBeInTheDocument();
    expect(screen.getByText(long)).toBeInTheDocument();
  }, 120_000);

  it('Deny of a request held on another machine posts the machine with it', async () => {
    await unlockHolder();
    render(<RequestsOverview {...props()} />);
    const item = await findRow('hostname');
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
    await vi.waitFor(() => expect(rowOf('hostname')).toBeDefined());
    const card = () => rowOf('hostname') as HTMLElement;
    expect(within(card()).getByText('10 s ago')).toBeInTheDocument();
    expect(within(card()).getByText('9 min left')).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(within(card()).getByText('8 min left')).toBeInTheDocument();
    expect(within(card()).getByText('20 s ago')).toBeInTheDocument();
  });
});
