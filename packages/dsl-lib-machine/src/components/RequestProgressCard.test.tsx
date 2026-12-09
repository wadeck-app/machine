import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AllowApi } from '../lib/allowFlow.js';
import { initialProgress, reduceProgress, type ProgressRecord } from '../lib/allowProgress.js';
import { RequestProgressCard } from './RequestProgressCard.js';
import { hoverTip } from '../testTooltip.js';

// A request that is only a progress display: ONE line (icon, command, machine, outcome, elapsed) and the thin stepper; the long wording is behind
// Details. A success collapses into a slim row 10 s after it ends; a failure stays open with its one-line cause until it is dismissed.

const T0 = 1_000_000;
const ROW = { id: 'aaaa1111', command: 'ls' };
const SKEW = "thinkcentre's clock is 3 min behind this machine (its time 10:00:00, this machine 10:03:00): fix its time sync (x)";
const inbox = { ok: true as const, delivery: 'inbox' as const, target: { uuid: 'u', name: 'thinkcentre' }, version: 2, fallback: { code: 'refused', cause: SKEW }, deliveryText: { tone: 'warning' as const, text: `thinkcentre did not take the document directly: stored in the relay inbox. Cause: ${SKEW}` } };
const direct = { ok: true as const, delivery: 'direct' as const, target: { uuid: 'u', name: 'thinkcentre' }, version: 2, deliveryText: { tone: 'success' as const, text: 'Delivered directly to thinkcentre (installed, 0.4 s)' } };

const start = (): ProgressRecord => initialProgress({ machineName: 'thinkcentre', held: true, now: T0 });
const stored = (): ProgressRecord => reduceProgress(reduceProgress(start(), { type: 'signed' }, T0), { type: 'result', result: inbox }, T0 + 500);
const released = (): ProgressRecord => reduceProgress(reduceProgress(reduceProgress(start(), { type: 'signed' }, T0), { type: 'result', result: direct }, T0 + 500), { type: 'hold', answer: { state: 'ended', outcome: 'allowed' } }, T0 + 4000);
const denied = (): ProgressRecord => reduceProgress(reduceProgress(reduceProgress(start(), { type: 'signed' }, T0), { type: 'result', result: direct }, T0 + 500), { type: 'hold', answer: { state: 'ended', outcome: 'denied' } }, T0 + 4000);
const signingFailed = (): ProgressRecord => reduceProgress(start(), { type: 'failed', message: 'wrong passphrase: nothing was signed' }, T0 + 300);

const props = (record: ProgressRecord, over: Partial<React.ComponentProps<typeof RequestProgressCard>> = {}): React.ComponentProps<typeof RequestProgressCard> => ({ row: ROW, record, now: T0 + 6000, canRetry: true, onRetry: vi.fn(), onDismiss: vi.fn(), ...over });
const card = () => screen.getByRole('listitem', { name: 'Held request ls' });

afterEach(() => vi.useRealTimers());

describe('the compact card of a running request', () => {
  it('is ONE line: the command in mono, the machine in mono, the outcome and the elapsed time; the stepper is under it', () => {
    render(<RequestProgressCard {...props(stored())} />);
    const c = card();
    expect(within(c).getByText('ls')).toHaveClass('font-mono');
    expect(within(c).getByText('thinkcentre')).toHaveClass('font-mono');
    expect(within(c).getByText('Waiting for the install')).toBeInTheDocument();
    expect(within(c).getByText('6 s')).toBeInTheDocument();
    expect(within(c).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    // No vertical list of steps until Details is opened.
    expect(within(c).queryByTestId('allow-progress-steps')).toBeNull();
  });

  it('says the delivery fact in one short line with its essence, and the long explanation is not rendered until Details is opened', async () => {
    render(<RequestProgressCard {...props(stored())} />);
    const c = card();
    expect(within(c).getByText('Stored on the relay (direct delivery refused: clock 3 min behind)')).toBeInTheDocument();
    expect(c).not.toHaveTextContent(/fix its time sync/);
    const details = within(c).getByRole('button', { name: 'Details' });
    expect(details).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(within(c).getByTestId('allow-progress-steps')).toBeInTheDocument();
    expect(within(c).getAllByText(/fix its time sync/)).toHaveLength(1);
    await userEvent.click(details);
    expect(within(c).queryByTestId('allow-progress-steps')).toBeNull();
  });

  it('shows no text twice or more: every sentence of the card is rendered once, Details open', async () => {
    render(<RequestProgressCard {...props(stored())} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Details' }));
    const seen = Array.from(card().querySelectorAll('*')).filter((e) => e.children.length === 0).map((e) => e.textContent ?? '').filter((t) => t.length > 12);
    const counts = new Map<string, number>();
    seen.forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1));
    expect(Array.from(counts.entries()).filter(([, n]) => n > 1)).toEqual([]);
  });

  it('has no Dismiss while it runs', () => {
    render(<RequestProgressCard {...props(stored())} />);
    expect(within(card()).queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });
});

describe('a finished request', () => {
  it('a success is slim AT ONCE (user feedback 2026-12-06): Released once, no bar, no chips, a Dismiss icon button at the right end, and it stays slim', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 4000);
    render(<RequestProgressCard {...props(released(), { now: T0 + 4000 })} />);
    const c = card();
    expect(within(c).getAllByText('Released')).toHaveLength(1);
    expect(within(c).queryByRole('progressbar')).toBeNull();
    expect(within(c).queryByTestId('allow-progress')).toBeNull();
    expect(within(c).getAllByRole('button').at(-1)).toHaveAccessibleName('Dismiss');
    act(() => { vi.advanceTimersByTime(11_000); });
    expect(within(c).queryByRole('progressbar')).toBeNull();
    expect(within(c).getByText('ls')).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
  });

  it('a request that ended long ago is slim at once (the tab was in the background)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 60_000);
    render(<RequestProgressCard {...props(released(), { now: T0 + 60_000 })} />);
    act(() => { vi.advanceTimersByTime(0); });
    expect(within(card()).queryByRole('progressbar')).toBeNull();
  });

  it('a failure stays expanded with its one-line cause, in the danger token, and does not collapse', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 4000);
    render(<RequestProgressCard {...props(denied(), { now: T0 + 4000 })} />);
    const c = card();
    expect(within(c).getByText('Not released')).toBeInTheDocument();
    // The cause is a danger Notice of the design system: announced as an alert.
    expect(within(c).getByRole('alert')).toHaveTextContent('denied: nothing ran');
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(within(c).getByRole('progressbar')).toBeInTheDocument();
    expect(within(c).getByText('denied: nothing ran')).toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'Allow again' })).toBeNull();
  });

  it('Dismiss calls the owner', async () => {
    const onDismiss = vi.fn();
    render(<RequestProgressCard {...props(denied(), { onDismiss })} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe('a failed signature', () => {
  it('shows the failure in the danger token with its cause and Allow again, which asks the owner to retry', async () => {
    const onRetry = vi.fn();
    render(<RequestProgressCard {...props(signingFailed(), { onRetry })} />);
    const c = card();
    expect(within(c).getByText('Signing failed')).toBeInTheDocument();
    expect(within(c).getByRole('alert')).toHaveTextContent('wrong passphrase: nothing was signed');
    await userEvent.click(within(c).getByRole('button', { name: 'Allow again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('offers no Allow again where Allow is not offered', () => {
    render(<RequestProgressCard {...props(signingFailed(), { canRetry: false })} />);
    expect(within(card()).queryByRole('button', { name: 'Allow again' })).toBeNull();
  });
});

describe('what the card tells next to the line', () => {
  it('a warning of the owner (the notice recipients were not sent) is one line under the stepper', () => {
    render(<RequestProgressCard {...props(stored(), { warning: 'the list of notice recipients was NOT sent' })} />);
    expect(within(card()).getByText('the list of notice recipients was NOT sent').closest('[role="status"]')?.className).toMatch(/text-warning-text/);
  });

  it('uses theme tokens only', () => {
    const { container } = render(<RequestProgressCard {...props(denied())} />);
    expect(container.innerHTML).not.toMatch(/(?:bg|text|border)-(?:red|green|blue|gray|slate|yellow|amber|emerald|orange)-\d/);
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });
});

describe('what was signed (one-click Allow)', () => {
  const SUMMARY = { short: 'allowed once', full: 'sh "ls" on thinkcentre, allowed once' };
  const signedWith = (): ProgressRecord => reduceProgress(start(), { type: 'signed', summary: SUMMARY }, T0);

  it('the progress line says "Signed: <short summary>", and Details has the full summary', async () => {
    render(<RequestProgressCard {...props(signedWith())} />);
    expect(within(card()).getByText('Signed: allowed once')).toBeInTheDocument();
    expect(within(card()).queryByTestId('signed-summary')).toBeNull();
    await userEvent.click(within(card()).getByRole('button', { name: 'Details' }));
    expect(within(card()).getByTestId('signed-summary')).toHaveTextContent('Signed: sh "ls" on thinkcentre, allowed once');
  });

  it('no summary (an Allow from the dialog or the table): no such line', () => {
    render(<RequestProgressCard {...props(stored())} />);
    expect(within(card()).queryByText(/^Signed:/)).toBeNull();
  });
});

// The header hierarchy (user feedback 2026-12-06, layout C chosen after an A/B test): the command is the primary element (14px mono, truncated with a
// tooltip, never wrapping the layout); the machine and the lifetime are muted 12px secondary text; the status is ONE badge next to the duration; a finished
// success is calm, a failure or a running step stays prominent.
const SIGNED = { short: 'permanent, until you remove it', full: 'sh "ls" on thinkcentre, permanent, until you remove it' };
const LONG = 'base64 -d | tar -xzf - -C /home/wadeck/sbx-capture-with-a-very-long-directory-name/and/another/level/below';

describe('the header of the card', () => {
  const releasedSigned = (): ProgressRecord => reduceProgress(released(), { type: 'signed', summary: SIGNED }, T0 + 4000);

  it('has the command as primary (mono 14px, truncated, full text in a tooltip) and the machine and the lifetime as muted 12px text', async () => {
    render(<RequestProgressCard {...props(releasedSigned(), { row: { id: 'aaaa1111', command: LONG } })} />);
    const c = screen.getByRole('listitem');
    const command = within(c).getByText(LONG);
    expect(command).toHaveClass('font-mono', 'text-sm');
    expect(await hoverTip(command)).toBe(LONG);
    expect(command.closest('.truncate')).toHaveClass('truncate', 'min-w-0');
    const machine = within(c).getByText('thinkcentre');
    expect(machine).toHaveClass('font-mono', 'text-muted', 'text-xs');
    const lifetime = within(c).getByText('Signed: permanent');
    expect(lifetime).toHaveClass('text-muted', 'text-xs');
    expect(await hoverTip(lifetime)).toBe(SIGNED.full);
    // The sentence is only in the tooltip (its sr-only copy, role=tooltip), never in the line itself.
    expect(within(c).queryAllByText(/until you remove it/).filter((e) => e.closest('[role="tooltip"]') === null)).toEqual([]);
  });

  it('shows ONE status badge, once on the whole card, and the duration', () => {
    render(<RequestProgressCard {...props(releasedSigned(), { now: T0 + 4000 })} />);
    const c = card();
    expect(within(c).getAllByText('Released')).toHaveLength(1);
    const status = within(c).getByTestId('allow-status');
    expect(status).toHaveTextContent('Released');
    expect(within(c).getAllByText('4 s')).toHaveLength(1);
  });

  it('a success drops the bar and the chips at once, and shows the duration and the buttons only on hover or focus (or when Details is open)', async () => {
    render(<RequestProgressCard {...props(releasedSigned(), { now: T0 + 4000 })} />);
    const c = card();
    expect(within(c).queryByTestId('allow-progress')).toBeNull();
    expect(within(c).queryByRole('progressbar')).toBeNull();
    const hidden = (el: HTMLElement) => el.closest('[class*="opacity-0"]');
    const reveals = (el: HTMLElement) => hidden(el)?.className ?? '';
    expect(reveals(within(c).getByText('4 s'))).toMatch(/group-hover:opacity-100/);
    expect(reveals(within(c).getByText('4 s'))).toMatch(/group-focus-within:opacity-100/);
    expect(reveals(within(c).getByRole('button', { name: 'Dismiss' }))).toMatch(/group-focus-within:opacity-100/);
    // Still in the tab order: focusing it shows it.
    await userEvent.tab();
    expect(within(c).getByRole('button', { name: 'Details' })).toHaveFocus();
    await userEvent.click(within(c).getByRole('button', { name: 'Details' }));
    expect(hidden(within(c).getByText('4 s'))).toBeNull();
    expect(hidden(within(c).getByRole('button', { name: 'Dismiss' }))).toBeNull();
  });

  it('a running or failed request keeps the bar, the chips, the duration and the buttons visible', () => {
    const { unmount } = render(<RequestProgressCard {...props(stored())} />);
    expect(within(card()).getByRole('progressbar')).toBeInTheDocument();
    expect(within(card()).getByText('6 s').closest('[class*="opacity-0"]')).toBeNull();
    unmount();
    render(<RequestProgressCard {...props(denied(), { now: T0 + 4000 })} />);
    expect(within(card()).getByRole('progressbar')).toBeInTheDocument();
    expect(within(card()).getByText('4 s').closest('[class*="opacity-0"]')).toBeNull();
    expect(within(card()).getByRole('button', { name: 'Dismiss' }).closest('[class*="opacity-0"]')).toBeNull();
  });

  it('keeps a running step prominent (primary chip) and a failed step prominent (danger chip and its cause)', () => {
    const { unmount } = render(<RequestProgressCard {...props(stored())} />);
    expect(within(within(card()).getByTestId('allow-progress')).getByText('Installed').className).toMatch(/text-primary/);
    unmount();
    render(<RequestProgressCard {...props(denied(), { now: T0 + 4000 })} />);
    expect(within(within(card()).getByTestId('allow-progress')).getByText('Released').className).toMatch(/danger/);
    expect(within(card()).getByRole('alert')).toHaveTextContent('denied: nothing ran');
    expect(within(card()).getByTestId('allow-status').querySelector('[class*="danger"]')).not.toBeNull();
  });
});

describe('a policy signed and recorded for a machine that is OFFLINE (no relay keeps it)', () => {
  const offlineResult = {
    ok: true as const,
    delivery: 'offline' as const,
    target: { uuid: 'u', name: 'thinkcentre' },
    version: 2,
    fallback: { code: 'unreachable', cause: 'connect timed out' },
    deliveryText: { tone: 'warning' as const, text: 'Signed and recorded here (version 2), not delivered yet: thinkcentre cannot be reached (connect timed out). It gets the policy when you run `machine admin distribute --policy f` while it is online' },
  };
  const offline = (): ProgressRecord => reduceProgress(reduceProgress(start(), { type: 'signed' }, T0), { type: 'result', result: offlineResult }, T0 + 500);

  it('shows a warning badge, never Installed or Delivery failed, names the machine and the cause, and offers no Allow again', () => {
    render(<RequestProgressCard {...props(offline(), { now: T0 + 4000 })} />);
    const c = card();
    expect(within(c).getByTestId('allow-status')).toHaveTextContent('Not delivered yet');
    expect(within(c).getByTestId('allow-status').querySelector('[class*="warning"]')).not.toBeNull();
    expect(within(c).queryByText('Installed', { selector: '[data-testid="allow-status"] *' })).toBeNull();
    expect(c).toHaveTextContent('Not delivered yet (thinkcentre is offline) connect timed out');
    expect(within(c).queryByRole('button', { name: 'Allow again' })).toBeNull();
    expect(within(c).queryByRole('alert')).toBeNull();
  });
});

describe('Retry delivery of a policy Allow to an OFFLINE machine (#279)', () => {
  const CMD = 'machine admin distribute --policy C:/cfg/policies/thinkcentre.json';
  const offlineResult = {
    ok: true as const,
    delivery: 'offline' as const,
    target: { uuid: 'u', name: 'thinkcentre' },
    version: 2,
    fallback: { code: 'unreachable', cause: 'connect timed out' },
    deliveryText: { tone: 'warning' as const, text: `Signed and recorded here (version 2), not delivered yet: thinkcentre cannot be reached (connect timed out). It gets the policy when you press Retry delivery, or run \`${CMD}\`, while it is online` },
  };
  const offline = (): ProgressRecord => reduceProgress(reduceProgress(start(), { type: 'signed' }, T0), { type: 'result', result: offlineResult }, T0 + 500);
  const machine = (state: 'delivered' | 'offline') => ({ uuid: 'u', name: 'thinkcentre', state, code: state === 'offline' ? 'unreachable' : 'direct', reason: state === 'offline' ? 'still offline: signed and recorded here, not delivered yet' : 'took the documents directly', next: state === 'offline' ? 'thinkcentre cannot be reached' : 'nothing to do' });
  const answer = (state: 'delivered' | 'offline') => ({ ok: true, subject: { uuid: 'u', name: 'thinkcentre' }, failed: false, report: {}, text: { out: '', err: '' }, machines: [machine(state)], retry: CMD, ...(state === 'offline' ? { stillOffline: [{ uuid: 'u', name: 'thinkcentre' }] } : {}) });
  const stub = (...posts: Array<unknown | Error>) => {
    const sent: Array<{ path: string; body: unknown }> = [];
    const queue = [...posts];
    const api: AllowApi = {
      elevate: async () => undefined,
      get: async () => ({}),
      post: async (path, body) => {
        sent.push({ path, body });
        const next = queue.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    };
    return { api, sent };
  };

  it('offers Retry delivery on the offline card, and only there (not for a relay inbox, not without the page api)', () => {
    const { api } = stub();
    const { unmount } = render(<RequestProgressCard {...props(offline(), { api })} />);
    expect(within(card()).getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
    unmount();
    render(<RequestProgressCard {...props(offline())} />);
    expect(within(card()).queryByRole('button', { name: 'Retry delivery' })).toBeNull();
    cleanup();
    render(<RequestProgressCard {...props(stored(), { api })} />);
    expect(within(card()).queryByRole('button', { name: 'Retry delivery' })).toBeNull();
  });

  it('delivered: posts {uuid} of the target, says the machine took it, ends the flow (onDelivered, no more button)', async () => {
    const { api, sent } = stub(answer('delivered'));
    const onDelivered = vi.fn();
    render(<RequestProgressCard {...props(offline(), { api, onDelivered })} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Retry delivery' }));
    expect(sent).toEqual([{ path: '/delivery-retry', body: { uuid: 'u' } }]);
    expect(await within(card()).findByText(/thinkcentre took the policy/)).toBeInTheDocument();
    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(within(card()).queryByRole('button', { name: 'Retry delivery' })).toBeNull();
  });

  it('says the fact and the fix ONCE before any retry: one notice, the Offline row, Retry delivery and Close; no bar of steps, no second line with the cause', () => {
    const { api } = stub();
    render(<RequestProgressCard {...props(offline(), { api })} />);
    const c = card();
    expect(c).toHaveTextContent('thinkcentre is offline (connect timed out): the policy is signed and recorded here, not delivered yet. Press Retry delivery once it is online.');
    expect(c.textContent?.match(/connect timed out/g)).toHaveLength(1);
    expect(within(c).queryByText(/Not delivered yet \(thinkcentre is offline\)/)).toBeNull();
    expect(within(c).getByText('Offline')).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    // The steps that are "not needed" are not drawn as a bar.
    expect(within(c).queryByText('Installed')).toBeNull();
    expect(within(c).queryByText('Released')).toBeNull();
  });

  it('draws no timeline in the details of an offline target, and does not repeat the explanation of the panel', async () => {
    const { api } = stub();
    render(<RequestProgressCard {...props(offline(), { api })} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Details' }));
    expect(within(card()).queryByTestId('allow-progress-steps')).toBeNull();
    expect(within(card()).queryByText(/It gets the policy when you press Retry delivery/)).toBeNull();
    expect(within(card()).getByText(/Policy version 2/)).toBeInTheDocument();
  });

  it('still offline: the SAME notice says "still offline" (the fact is not stated again), the button stays, a second retry that delivers ends it', async () => {
    const { api, sent } = stub(answer('offline'), answer('delivered'));
    const onDelivered = vi.fn();
    render(<RequestProgressCard {...props(offline(), { api, onDelivered })} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Retry delivery' }));
    await within(card()).findByText(/thinkcentre is still offline/);
    const c = card();
    // The word says the fact in the notice, and is the Badge of the machine row: nowhere else.
    expect(c.textContent?.match(/offline/gi)?.length).toBe(2);
    expect(c.textContent?.match(/not delivered yet/g)).toHaveLength(1);
    expect(within(c).queryByLabelText('Machines that need attention')).toBeNull();
    expect(within(c).queryByRole('button', { name: 'Details', expanded: true })).toBeNull();
    expect(onDelivered).not.toHaveBeenCalled();
    await userEvent.click(within(card()).getByRole('button', { name: 'Retry delivery' }));
    expect(await within(card()).findByText(/thinkcentre took the policy/)).toBeInTheDocument();
    expect(sent).toHaveLength(2);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it('nothing retained (the daemon restarted): ONE notice with the cause, the CLI command shown, a Copy command button, no Retry delivery button any more', async () => {
    const restarted = Object.assign(new Error('this machine keeps no documents to send again for u: the daemon keeps them only in memory, they are lost when the daemon restarts. Run `machine admin distribute u` in a terminal'), { status: 409 });
    const { api } = stub(restarted);
    render(<RequestProgressCard {...props(offline(), { api })} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Retry delivery' }));
    expect(await within(card()).findByText(/the daemon restarted: it holds nothing to send again/)).toBeInTheDocument();
    expect(within(card()).getByText(CMD)).toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(within(card()).queryByRole('button', { name: 'Retry delivery' })).toBeNull();
    expect(within(card()).queryByRole('alert')).toBeNull();
  });

  it('any other refusal is an alert with its sentence and the button stays', async () => {
    const { api } = stub(Object.assign(new Error('no admin relay token: run machine admin login'), { kind: 'no-admin-token' }));
    render(<RequestProgressCard {...props(offline(), { api })} />);
    await userEvent.click(within(card()).getByRole('button', { name: 'Retry delivery' }));
    expect(await within(card()).findByRole('alert')).toHaveTextContent('no admin relay token: run machine admin login');
    expect(within(card()).getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
  });
});
