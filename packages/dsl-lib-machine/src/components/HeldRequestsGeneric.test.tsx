import React from 'react';
import { generateSigningKeyPair, encryptAdminKey, keyId, type SignedPolicy } from '@wadeck-app/machine-core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signingsSettled } from '../lib/allowFlow.js';
import { lifetimeMemory } from '../lib/quickAllow.js';
import { AllowRequestsTable, type PendingRequestRow } from './AllowRequestsTable.js';
import { HeldRequests, type HeldRequestRow } from './HeldRequests.js';

// User rule 2026-12-05: a recognised read-only request is PROPOSED as a generic typed template (pre-selected, visible, switchable back to the exact
// command). Only the text that is signed changes: the signature is the usual Allow one.

const PASSPHRASE = 'correct horse battery staple 7391';
const SELF = '22222222-2222-4222-8222-222222222222';
const PEER = '11111111-1111-4111-8111-111111111111';
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const ALLOW = { available: true, machine: { uuid: SELF, name: 'desktop' }, note: '' };

const row = (id: string, command: string, extra: Partial<HeldRequestRow> = {}): HeldRequestRow => ({ id, peerText: 'thinkcentre', peer: PEER, shell: 'sh', command, secondsLeft: 300, askedText: '5 s ago', countText: 'waiting now', nextCommand: `machine admin allow desktop --shell sh -- ${command}`, nextWhere: '', ...extra });
const context = () => ({ ok: true, target: { uuid: SELF, name: 'desktop' }, toSelf: true, policyMode: 'admin', adminKeyId: keyId(admin.publicKey), adminPublicKey: admin.publicKey, current: null as SignedPolicy | null, source: 'installed on this machine', delivery: 'install' });

let bodies: Array<{ policy: SignedPolicy }>;
beforeEach(() => {
  bodies = [];
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    if (url.startsWith('GET /api/modules/machine/allow/')) {
      return context();
    }
    if (url === 'GET /api/modules/machine/admin-key') {
      return { file: keyFile };
    }
    if (url === 'POST /api/modules/machine/allow') {
      bodies.push(body as { policy: SignedPolicy });
      return { ok: true, target: { uuid: SELF, name: 'desktop' }, version: 1, delivery: 'installed' };
    }
    if (url.startsWith('GET /api/modules/machine/hold-progress/')) {
      return { state: 'held' };
    }
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate: vi.fn(async () => undefined), fetcher }, configurable: true, writable: true });
});
afterEach(async () => {
  await signingsSettled();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
  lifetimeMemory.reset();
  window.localStorage.clear();
});

const itemOf = (command: string) => screen.getByRole('listitem', { name: `Held request ${command}` });
const scopeOf = (command: string) => within(itemOf(command)).queryByLabelText('Allow as');
const inline = (rows: HeldRequestRow[]) => render(<HeldRequests rows={rows} allow={ALLOW} allowStyle="inline" />);
const entriesPosted = () => (bodies[0] as { policy: SignedPolicy }).policy.body.defaults;

describe('the card proposes the generic template of a read-only request', () => {
  it('pre-selects the generic template, shows what it accepts and refuses, and keeps the exact entry one choice away', async () => {
    inline([row('aaaa1111', 'systemctl status nginx')]);
    const select = scopeOf('systemctl status nginx') as HTMLSelectElement;
    expect(select).toHaveValue('generic');
    expect(within(select).getByRole('option', { name: /systemctl status <unit:name\(dot\)>/ })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: /systemctl status nginx/ })).toBeInTheDocument();
    expect(within(itemOf('systemctl status nginx')).getByTestId('generic-preview')).toHaveTextContent(/Accepts systemctl status job1.*Refuses systemctl status -a/);
    // The template that the Allow signs is shown with its placeholder as a chip (user rule #255).
    expect(within(within(itemOf('systemctl status nginx')).getByTestId('generic-preview')).getByTestId('pattern-chip')).toHaveTextContent('<unit:name(dot)>');
    await userEvent.selectOptions(select, 'exact');
    expect(select).toHaveValue('exact');
    expect(within(itemOf('systemctl status nginx')).queryByTestId('generic-preview')).toBeNull();
    expect(bodies).toEqual([]);
  });

  it.each(['hostname', 'df -h /home/wadeck', 'ls -la /home', 'orch deploy', 'systemctl restart nginx'])('%s has no proposal: no select, the exact command only', (command) => {
    inline([row('bbbb2222', command)]);
    expect(scopeOf(command)).toBeNull();
    expect(within(itemOf(command)).queryByTestId('generic-preview')).toBeNull();
  });

  it('a renewal keeps its entry: no proposal', () => {
    inline([row('cccc3333', 'systemctl status nginx', { renewal: { entry: 'systemctl status nginx', typed: false, own: false, note: 'used up', maxCalls: 1 } as never })]);
    expect(scopeOf('systemctl status nginx')).toBeNull();
  });

  it('signs the template once the key is typed: the policy holds a typed entry, nothing else changed', async () => {
    inline([row('aaaa1111', 'systemctl status nginx')]);
    await userEvent.click(within(itemOf('systemctl status nginx')).getByRole('button', { name: 'Allow' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    await waitFor(() => expect(bodies).toHaveLength(1), { timeout: 20_000 });
    expect(entriesPosted()).toEqual([{ shell: 'sh', template: 'systemctl status <unit:name(dot)>' }]);
  }, 120_000);

  it('the exact choice signs the command that was asked', async () => {
    inline([row('aaaa1111', 'systemctl status nginx')]);
    await userEvent.selectOptions(scopeOf('systemctl status nginx') as HTMLElement, 'exact');
    await userEvent.click(within(itemOf('systemctl status nginx')).getByRole('button', { name: 'Allow' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    await waitFor(() => expect(bodies).toHaveLength(1), { timeout: 20_000 });
    expect(entriesPosted()).toEqual([{ shell: 'sh', command: 'systemctl status nginx' }]);
  }, 120_000);

  it('the batch bar signs each selected card with its own scope (one generic, one exact, one not recognised)', async () => {
    inline([row('aaaa1111', 'systemctl status nginx'), row('bbbb2222', 'journalctl -n 50'), row('cccc3333', 'make ls')]);
    await userEvent.selectOptions(scopeOf('journalctl -n 50') as HTMLElement, 'exact');
    for (const c of ['systemctl status nginx', 'journalctl -n 50', 'make ls']) await userEvent.click(screen.getByRole('checkbox', { name: `Select ${c}` }));
    await userEvent.click(screen.getByRole('button', { name: 'Allow 3 selected' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    await waitFor(() => expect(bodies).toHaveLength(1), { timeout: 20_000 });
    expect(entriesPosted()).toEqual(expect.arrayContaining([
      expect.objectContaining({ shell: 'sh', template: 'systemctl status <unit:name(dot)>' }),
      expect.objectContaining({ shell: 'sh', command: 'journalctl -n 50' }),
      expect.objectContaining({ shell: 'sh', command: 'make ls' }),
    ]));
    expect(entriesPosted()).toHaveLength(3);
  }, 120_000);
});

describe('the dialog proposes the same', () => {
  it('opened from a card: the dialog starts from the scope of the card and shows the template as the entry', async () => {
    render(<HeldRequests rows={[row('aaaa1111', 'systemctl status nginx')]} allow={ALLOW} allowStyle="dialog" />);
    await userEvent.click(within(itemOf('systemctl status nginx')).getByRole('button', { name: 'Allow' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByLabelText('Allow as')).toHaveValue('generic');
    expect(dialog).toHaveTextContent('systemctl status <unit:name(dot)>');
    expect(dialog).toHaveTextContent(/any command of this form/);
    await userEvent.selectOptions(within(dialog).getByLabelText('Allow as'), 'exact');
    expect(dialog).toHaveTextContent(/exactly this command/);
  });

  it('the table of pending requests signs the template at once (no dialog, no "Allow as" choice) and names the entry that was signed', async () => {
    const pending: PendingRequestRow = { peerText: 'thinkcentre', peer: PEER, shell: 'sh', command: 'systemctl status nginx', countText: '1', firstSeenText: 'now', lastSeenText: 'now', nextCommand: 'x', nextWhere: '' };
    render(<AllowRequestsTable rows={[pending]} allow={ALLOW} />);
    await userEvent.click(screen.getByRole('button', { name: 'Allow systemctl status nginx' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByLabelText('Allow as')).toBeNull();
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    await waitFor(() => expect(bodies).toHaveLength(1), { timeout: 20_000 });
    // The lifetime is the dropdown's: Once by default (the dialog of the refused list proposed Permanent).
    expect(entriesPosted()).toEqual([{ shell: 'sh', template: 'systemctl status <unit:name(dot)>', limits: { maxCalls: 1 } }]);
    expect(await screen.findByText(/Allowed sh "systemctl status <unit:name\(dot\)>"/)).toBeInTheDocument();
  }, 120_000);
});
