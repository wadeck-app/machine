import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AllowApi, AllowResult } from '../lib/allowFlow.js';
import { RowDeliveryNotice } from './RowDeliveryNotice.js';

// The notice of a row whose Allow was signed but not delivered (variant B, #334): ONE plain line, Retry delivery, a Details fold with everything technical.

const CMD = 'machine admin resend --policy C:/cfg/policies/thinkcentre.json';
const result: AllowResult = {
  ok: true,
  delivery: 'offline',
  target: { uuid: 'u', name: 'thinkcentre' },
  version: 2,
  fallback: { code: 'unreachable', cause: 'connect ETIMEDOUT 10.0.0.5:7000' },
  deliveryText: { tone: 'warning', text: `Signed and recorded here (version 2), not delivered yet: thinkcentre cannot be reached. It gets the policy when you press Retry delivery, or run \`${CMD}\` while it is online` },
};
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
      // MACH-361: the wake asked before the retry takes none of the scripted answers.
      if (path === '/wake') {
        return { ok: true };
      }
      const next = queue.shift();
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },
  };
  return { api, sent };
};
const mount = (api: AllowApi, over: Partial<React.ComponentProps<typeof RowDeliveryNotice>> = {}) => render(<RowDeliveryNotice api={api} result={result} onDelivered={vi.fn()} onDismiss={vi.fn()} {...over} />);

describe('RowDeliveryNotice', () => {
  it('is ONE plain line with Retry delivery and Dismiss; the address, the port, the flag and the command are only in Details', async () => {
    mount(stub().api);
    expect(screen.getByText('thinkcentre is offline: signed, not delivered')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    expect(screen.queryByText(/ETIMEDOUT/)).toBeNull();
    expect(screen.queryByText(/machine admin resend/)).toBeNull();
    await userEvent.click(screen.getByText('Details'));
    expect(screen.getByText('Cause: connect ETIMEDOUT 10.0.0.5:7000')).toBeInTheDocument();
    expect(screen.getByText(/Policy version 2\. `machine allowed thinkcentre` lists it\./)).toBeInTheDocument();
    expect(screen.getByText(/run `machine admin resend --policy/)).toBeInTheDocument();
  });

  it('delivered: posts the uuid of the target, tells the owner (the row leaves), no second post', async () => {
    const { api, sent } = stub(answer('delivered'));
    const onDelivered = vi.fn();
    mount(api, { onDelivered });
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(await screen.findByText('thinkcentre took the policy.')).toBeInTheDocument();
    expect(sent).toEqual([{ path: '/wake', body: { machine: 'u', ifConfigured: true } }, { path: '/delivery-retry', body: { uuid: 'u' } }]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it('still offline: the SAME line says "still offline", the button stays, a second retry that delivers ends it', async () => {
    const { api, sent } = stub(answer('offline'), answer('delivered'));
    const onDelivered = vi.fn();
    mount(api, { onDelivered });
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(await screen.findByText('thinkcentre is still offline: signed, not delivered')).toBeInTheDocument();
    expect(onDelivered).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(await screen.findByText('thinkcentre took the policy.')).toBeInTheDocument();
    expect(sent.filter((s) => s.path === '/delivery-retry')).toHaveLength(2);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it('nothing retained (the daemon restarted): one line, the terminal command in Details, Copy command instead of Retry delivery', async () => {
    const restarted = Object.assign(new Error('this machine keeps no documents to send again for u: the daemon keeps them only in memory, they are lost when the daemon restarts. Run `machine admin resend u` in a terminal'), { status: 409 });
    mount(stub(restarted).api);
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(await screen.findByText('thinkcentre is offline and the daemon restarted: nothing to send again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry delivery' })).toBeNull();
    await userEvent.click(screen.getByText('Details'));
    expect(screen.getByText(CMD)).toBeInTheDocument();
  });

  it('any other refusal is an alert with its sentence and the button stays', async () => {
    mount(stub(Object.assign(new Error('no admin relay token: run machine admin login'), { kind: 'no-admin-token' })).api);
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('no admin relay token: run machine admin login');
    expect(screen.getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
  });

  it('Dismiss tells the owner', async () => {
    const onDismiss = vi.fn();
    mount(stub().api, { onDismiss });
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('shows Details open nowhere by default (the fold is closed)', () => {
    mount(stub().api);
    expect(within(screen.getByText('Details').closest('div') as HTMLElement).queryByText(/Cause:/)).toBeNull();
  });
});

describe('RowDeliveryNotice: the sleeping target is woken before the retry (MACH-361)', () => {
  it('says "Waking <machine>..." while the retry wakes it, and the cause when it did not wake', async () => {
    let refuse: (e: Error) => void = () => undefined;
    const { api, sent } = stub();
    const post = api.post;
    api.post = async (path, body) => {
      await post(path, body);
      return path === '/wake' ? new Promise((_, reject) => (refuse = reject)) : answer('offline');
    };
    mount(api);
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(await screen.findByText('Waking thinkcentre...', undefined, { timeout: 3000 })).toBeInTheDocument();
    refuse(new Error('thinkcentre did not answer within 60 s'));
    expect(await screen.findByRole('alert')).toHaveTextContent('thinkcentre did not wake: thinkcentre did not answer within 60 s');
    expect(screen.queryByText('Waking thinkcentre...')).toBeNull();
    expect(sent.map((s) => s.path)).toEqual(['/wake', '/delivery-retry']);
  });
});
