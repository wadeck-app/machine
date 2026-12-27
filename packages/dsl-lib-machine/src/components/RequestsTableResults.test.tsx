import { deliveryFailureSentence } from '@wadeck-app/machine-core';
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastContext } from '@wadeck-app/dsl-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AllowResult } from '../lib/allowFlow.js';
import type { PendingRequestRow } from './requestRows.js';
import type { HeldRequestRow } from './requestRows.js';
import { RequestsTable } from './RequestsTable.js';

// What an Allow leaves on the Requests page, variant B (#334): the progress is a word in the State cell of ITS row, a success is a toast of at most 8 words and the row leaves, a policy
// signed but not delivered keeps its row with ONE line, Retry delivery and Details. No banner, no progress card, no "Released" card under the table.
// RowAllow (the signature) is replaced by a stub that fires the events the real one fires: the flow of the signature has its own tests (InlineAllow*.test.tsx).

let rowAllowProps: { onEvent: (e: unknown) => void; onDone: (r: unknown) => void; onClose: () => void } | undefined;
vi.mock('./RowAllow.js', () => ({
  RowAllow: (props: { onEvent: (e: unknown) => void; onDone: (r: unknown) => void; onClose: () => void }) => {
    rowAllowProps = props;
    return <div data-testid="row-allow-stub" />;
  },
}));

const THINK = { uuid: '11111111-1111-4111-8111-111111111111', name: 'thinkcentre' };
const NOW = Date.now();
const target = { uuid: THINK.uuid, name: 'thinkcentre' };
const direct: AllowResult = { ok: true, delivery: 'direct', target, version: 4 };
const offline: AllowResult = { ok: true, delivery: 'offline', target, version: 4, fallback: { code: 'unreachable', cause: 'connect ETIMEDOUT 10.0.0.5:7000' } };

const held = (over: Partial<HeldRequestRow> = {}): HeldRequestRow => ({
  id: 'r1',
  peerText: 'laptop',
  peer: '33333333-3333-4333-8333-333333333333',
  shell: 'sh',
  command: 'df -h',
  secondsLeft: 500,
  askedText: '10 s ago',
  askedSecondsAgo: 10,
  countText: 'waiting now',
  nextCommand: 'machine admin allow thinkcentre -- df -h',
  nextWhere: '',
  fetchedAtMs: NOW,
  machine: THINK,
  canAllow: true,
  ...over,
});
const refusedRow = (): PendingRequestRow => ({
  peerText: 'laptop',
  peer: '33333333-3333-4333-8333-333333333333',
  shell: 'sh',
  command: 'free -m',
  countText: '2 times',
  firstSeenText: '2 h ago',
  lastSeenText: '60 s ago',
  lastSeenAt: Math.floor(NOW / 1000) - 60,
  nextCommand: 'machine admin allow thinkcentre -- free -m',
  nextWhere: '',
});

let hold: { state: string; outcome?: string };
let posts: Array<{ url: string; body: unknown }>;
let retryAnswer: unknown;
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };

beforeEach(() => {
  hold = { state: 'held' };
  posts = [];
  retryAnswer = undefined;
  rowAllowProps = undefined;
  Object.values(toast).forEach((f) => f.mockReset());
  window.localStorage.clear();
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    if (url.startsWith('GET /api/modules/machine/hold-progress/')) {
      return hold;
    }
    if (url === 'POST /api/modules/machine/delivery-retry') {
      posts.push({ url, body });
      return retryAnswer;
    }
    if (url.startsWith('GET /api/modules/machine/allow/')) {
      throw new Error('stop here: the stub signs');
    }
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate: vi.fn(async () => undefined), fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
  window.localStorage.clear();
});

const renderTable = (over: Partial<React.ComponentProps<typeof RequestsTable>> = {}, withToast = true) => {
  const ui = <RequestsTable selfUuid="s" held={[held()]} allow={{ available: true, machine: { uuid: 's', name: 'midgard2' }, note: '' }} refused={[]} initialState="all" {...over} />;
  return render(withToast ? <ToastContext.Provider value={toast}>{ui}</ToastContext.Provider> : ui);
};
const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
const rowOf = (command: string) => rows().find((r) => within(r).queryByTestId('command-text')?.textContent?.startsWith(command)) as HTMLElement;
const allow = async (command: string) => {
  await userEvent.click(within(rowOf(command)).getByRole('button', { name: 'Allow' }));
  await waitFor(() => expect(rowAllowProps).toBeDefined());
};
const fire = async (event: unknown) => {
  const { act } = await import('@testing-library/react');
  await act(async () => (rowAllowProps as NonNullable<typeof rowAllowProps>).onEvent(event));
};
// What InlineAllow does when the daemon answers: the event `result`, then onDone, in the same tick (the answer of the hold polling can only come later).
const done = async (result: unknown) => {
  const { act } = await import('@testing-library/react');
  await act(async () => {
    const p = rowAllowProps as NonNullable<typeof rowAllowProps>;
    p.onEvent({ type: 'result', result });
    p.onDone(result);
  });
};

describe('progress: a word in the State cell of the row, no card', () => {
  it('Signing, then Delivering, then Releasing, in the State cell of the row that was allowed', async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    expect(within(rowOf('df -h')).getByText('Signing')).toBeInTheDocument();
    await fire({ type: 'signed' });
    expect(within(rowOf('df -h')).getByText('Delivering')).toBeInTheDocument();
    await fire({ type: 'result', result: direct });
    expect(await within(rowOf('df -h')).findByText('Releasing')).toBeInTheDocument();
  });

  it('draws no progress card, no bar, no list "Answered just now", no steps', async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'signed' });
    await fire({ type: 'result', result: direct });
    expect(screen.queryByRole('list', { name: 'Answered just now' })).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByTestId('allow-progress')).toBeNull();
    expect(screen.queryByText('Released')).toBeNull();
  });
});

describe('success: a toast of at most 8 words, the row leaves, no banner', () => {
  it('a held request: the target released it -> toast "Allowed df -h on thinkcentre" and the row is gone', async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'signed' });
    hold = { state: 'ended', outcome: 'allowed' };
    await done(direct);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Allowed df -h on thinkcentre'));
    expect(toast.success).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText('df -h')).toBeNull());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/lists it/)).toBeNull();
  });

  it('a refused request: toast "Allowed free -m on thinkcentre", the row leaves, no green banner with the policy version', async () => {
    renderTable({ held: [], refused: [{ machine: THINK, allow: { available: true, machine: THINK, note: '' }, rows: [refusedRow()] }] });
    await allow('free -m');
    await done(direct);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Allowed free -m on thinkcentre for Once'));
    expect(screen.queryByText('free -m')).toBeNull();
    expect(screen.queryByText(/policy version/i)).toBeNull();
    expect(screen.queryByText(/lists it/)).toBeNull();
  });

  it('without a toast host the same 8 words are a visible line: never silent', async () => {
    renderTable({ held: [], refused: [{ machine: THINK, allow: { available: true, machine: THINK, note: '' }, rows: [refusedRow()] }] }, false);
    await allow('free -m');
    await done(direct);
    expect(await screen.findByText('Allowed free -m on thinkcentre for Once')).toBeInTheDocument();
  });

  // #378: the Requests table lists what needs a decision or an action. An allowed request is not one: its row leaves, what the toast cannot say is ONE line above the table.
  it('an Allow whose notice recipients were not sent: the row leaves, the warning is a line above the table (never lost)', async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'signed' });
    hold = { state: 'ended', outcome: 'allowed' };
    await done({ ...direct, noticeRecipients: 'failed', noticeRecipientsMessage: 'the list of notice recipients was NOT sent' });
    expect(await screen.findByText('the list of notice recipients was NOT sent')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('command-text')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('Allowed df -h on thinkcentre');
  });

  it('expired entries removed by the Allow: no "Allowed" row, the information is a line above the table', async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'signed' });
    hold = { state: 'ended', outcome: 'allowed' };
    await done({ ...direct, prunedExpired: 1 });
    expect(await screen.findByText('Also removed 1 expired entry from the policy.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('command-text')).toBeNull());
    expect(screen.queryByText('Allowed')).toBeNull();
  });

  it('two requests of the same command allowed with the same information: ONE line, no row', async () => {
    renderTable({ held: [held({ id: 'r1' }), held({ id: 'r2' })] });
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'signed' });
    hold = { state: 'ended', outcome: 'allowed' };
    await done({ ...direct, prunedExpired: 1 });
    await waitFor(() => expect(rows().length).toBe(1));
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'signed' });
    await done({ ...direct, prunedExpired: 1 });
    await waitFor(() => expect(screen.queryByTestId('command-text')).toBeNull());
    expect(screen.getAllByText('Also removed 1 expired entry from the policy.')).toHaveLength(1);
  });
});

describe('signed, not delivered: the row stays', () => {
  const offlineRow = async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'signed' });
    await done(offline);
  };

  it('State "Not delivered" (warning), ONE line, Retry delivery and a Details fold; the old 35-word card is gone', async () => {
    await offlineRow();
    const row = rowOf('df -h');
    expect(within(row).getByText('Not delivered')).toBeInTheDocument();
    expect(within(row).getByText('thinkcentre is offline: signed, not delivered')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
    expect(within(row).getByText('Details')).toBeInTheDocument();
    expect(row).not.toHaveTextContent(/ETIMEDOUT/);
    expect(screen.queryByText(/Not delivered yet/)).toBeNull();
    expect(screen.queryByText(/Press Retry delivery once it is online/)).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('the Details hold the cause, the policy version and `machine allowed thinkcentre`', async () => {
    await offlineRow();
    await userEvent.click(within(rowOf('df -h')).getByText('Details'));
    expect(within(rowOf('df -h')).getByText('Cause: connect ETIMEDOUT 10.0.0.5:7000')).toBeInTheDocument();
    expect(within(rowOf('df -h')).getByText(/Policy version 4\. `machine allowed thinkcentre` lists it\./)).toBeInTheDocument();
  });

  it('Retry delivery that delivers: a toast, the row leaves (no passphrase asked: the retained policy is sent again)', async () => {
    retryAnswer = { ok: true, subject: target, failed: false, report: {}, text: { out: '', err: '' }, machines: [{ uuid: THINK.uuid, name: 'thinkcentre', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' }], retry: '' };
    await offlineRow();
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Retry delivery' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Allowed df -h on thinkcentre'));
    expect(posts).toEqual([{ url: 'POST /api/modules/machine/delivery-retry', body: { uuid: THINK.uuid } }]);
    await waitFor(() => expect(screen.queryByText('df -h')).toBeNull());
  });

  it('Dismiss removes the row', async () => {
    await offlineRow();
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('df -h')).toBeNull();
  });

  it('a refused request allowed to an offline machine keeps ITS row with the same line and Retry delivery', async () => {
    renderTable({ held: [], refused: [{ machine: THINK, allow: { available: true, machine: THINK, note: '' }, rows: [refusedRow()] }] });
    await allow('free -m');
    await done(offline);
    const row = rowOf('free -m');
    expect(within(row).getByText('Not delivered')).toBeInTheDocument();
    expect(within(row).getByText('thinkcentre is offline: signed, not delivered')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('a failed Allow: the row says which step and why', () => {
  it('a failed signature: State "Failed", the plain cause on ONE line, Allow again; the technical text only in Details', async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'failed', message: 'wrong passphrase: nothing was signed' });
    const row = rowOf('df -h');
    expect(within(row).getByText('Failed')).toBeInTheDocument();
    expect(within(row).getByText('Failed: wrong passphrase: nothing was signed')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Allow again' })).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a delivery refused as stale-base (T2): State "Not delivered", the cause and the next step IN the row, Reload and allow again, no Retry delivery, no "See Details"', async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'signed' });
    await fire({ type: 'failed', message: deliveryFailureSentence({ kind: 'stale-base', machine: 'thinkcentre', version: 5, cause: 'stale-base', remoteVersion: 7, baseVersion: 4 }) });
    const row = rowOf('df -h');
    expect(within(row).getByText('Not delivered')).toBeInTheDocument();
    expect(within(row).getByText('thinkcentre changed after it was read (it is at version 7): nothing is in force')).toBeInTheDocument();
    expect(within(row).getByText(/Allow it again: the page reads its policy first/)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Reload and allow again' })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Retry delivery' })).toBeNull();
    expect(within(row).queryByText(/See Details/)).toBeNull();
  });

  it('Dismiss of a failure brings the plain waiting row back (the request is still held)', async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'failed', message: 'wrong passphrase: nothing was signed' });
    await userEvent.click(within(rowOf('df -h')).getByRole('button', { name: 'Dismiss' }));
    expect(within(rowOf('df -h')).getByText('Waiting')).toBeInTheDocument();
  });

  it('the target refused it after all: State "Denied", the reason in the line, no Allow again', async () => {
    renderTable();
    await allow('df -h');
    await fire({ type: 'start' });
    await fire({ type: 'signed' });
    hold = { state: 'ended', outcome: 'denied' };
    await fire({ type: 'result', result: direct });
    expect(await within(rowOf('df -h')).findByText('Denied: nothing ran')).toBeInTheDocument();
    expect(within(rowOf('df -h')).queryByRole('button', { name: 'Allow again' })).toBeNull();
  });
});
