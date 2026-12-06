import React from 'react';
import { generateSigningKeyPair, encryptAdminKey, keyId, type InputDeclaration } from '@wadeck-app/machine-core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signingsSettled } from '../lib/allowFlow.js';
import { AllowRequestsTable, type PendingRequestRow } from './AllowRequestsTable.js';
import { HeldRequests, type HeldRequestRow } from './HeldRequests.js';

// User feedback 2026-12-06: "I did not even know there was a STDIN in the allow". The stdin the caller declared is part of what an Allow signs, so every surface
// that can sign one shows it BEFORE the click, as a badge next to the other flags, "asked by the caller, not decided by you".

const SELF = '22222222-2222-4222-8222-222222222222';
const PEER = '11111111-1111-4111-8111-111111111111';
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, 'correct horse battery staple 7391'));
const ALLOW = { available: true, machine: { uuid: SELF, name: 'desktop' }, note: '' };

// 64 KiB json: broad (above 16 KiB). The case of the user.
const JSON_64K = { format: 'json', maxBytes: 65536, chars: ['letters', 'digits', 'space', 'json'] } as unknown as InputDeclaration;
// Narrow: 4 KiB of letters and digits.
const TEXT_4K = { format: 'text', maxBytes: 4096, chars: ['letters', 'digits'] } as unknown as InputDeclaration;

const row = (id: string, command: string, extra: Partial<HeldRequestRow> = {}): HeldRequestRow => ({ id, peerText: 'thinkcentre', peer: PEER, shell: 'sh', command, secondsLeft: 300, askedText: '5 s ago', countText: 'waiting now', nextCommand: `machine admin allow desktop --shell sh -- ${command}`, nextWhere: '', ...extra });
const context = () => ({ ok: true, target: { uuid: SELF, name: 'desktop' }, toSelf: true, policyMode: 'admin', adminKeyId: keyId(admin.publicKey), adminPublicKey: admin.publicKey, current: null, source: 'installed on this machine', delivery: 'install' });

beforeEach(() => {
  const fetcher = async (url: string) => {
    if (url.startsWith('GET /api/modules/machine/allow/')) {
      return context();
    }
    if (url === 'GET /api/modules/machine/admin-key') {
      return { file: keyFile };
    }
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate: vi.fn(async () => undefined), fetcher }, configurable: true, writable: true });
});
afterEach(async () => {
  await signingsSettled();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const itemOf = (command: string) => screen.getByRole('listitem', { name: `Held request ${command}` });

describe('the held card says the Allow accepts stdin', () => {
  it('collapsed card (Details closed), dialog style: a broad badge on the status line, with the one-sentence tip', () => {
    render(<HeldRequests rows={[row('aaaa1111', 'queue push remote.probe2 --stdin --cli-foreground', { inputDecl: JSON_64K })]} allow={ALLOW} />);
    const item = itemOf('queue push remote.probe2 --stdin --cli-foreground');
    const badge = within(item).getByTestId('stdin-badge');
    expect(badge).toHaveTextContent('Accepts stdin: json, up to 64 KiB (broad)');
    expect(badge).toHaveAttribute('data-broad', 'true');
    expect(within(item).queryByTestId('held-details')).toBeNull();
    expect(within(item).getByRole('button', { name: 'About: stdin' })).toHaveAccessibleDescription(/it is part of what you allow.*asked by the caller, not decided by you/);
  });

  it('inline style, and it stays while the passphrase form of the card is open', async () => {
    render(<HeldRequests rows={[row('aaaa1111', 'task run x', { inputDecl: JSON_64K })]} allow={ALLOW} allowStyle="inline" />);
    const item = itemOf('task run x');
    expect(within(item).getByTestId('stdin-badge')).toBeInTheDocument();
    await userEvent.click(within(item).getByRole('button', { name: 'Allow' }));
    await within(item).findByLabelText('Admin passphrase');
    expect(within(item).getByTestId('stdin-badge')).toBeInTheDocument();
  });

  it('a narrow declaration is a plain warning, not the broad one', () => {
    render(<HeldRequests rows={[row('aaaa1111', 'task run y', { inputDecl: TEXT_4K })]} allow={ALLOW} />);
    const badge = within(itemOf('task run y')).getByTestId('stdin-badge');
    expect(badge).toHaveTextContent('Accepts stdin: text, up to 4 KiB');
    expect(badge).not.toHaveTextContent('broad');
    expect(badge).toHaveAttribute('data-broad', 'false');
  });

  it('a request without a declaration has no badge', () => {
    render(<HeldRequests rows={[row('aaaa1111', 'hostname')]} allow={ALLOW} />);
    expect(within(itemOf('hostname')).queryByTestId('stdin-badge')).toBeNull();
  });
});

describe('the Allow dialog', () => {
  it('shows the badge in the visible part of the dialog (not only in the folded details)', async () => {
    render(<HeldRequests rows={[row('aaaa1111', 'task run x', { inputDecl: JSON_64K })]} allow={ALLOW} />);
    await userEvent.click(within(itemOf('task run x')).getByRole('button', { name: 'Allow' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByLabelText('Admin passphrase');
    const badge = within(dialog).getByTestId('stdin-badge');
    expect(badge).toHaveTextContent('Accepts stdin: json, up to 64 KiB (broad)');
    // Not inside a closed <details>.
    expect(badge.closest('details')).toBeNull();
  });
});

describe('the pending requests table', () => {
  const pending = (command: string, inputDecl?: InputDeclaration): PendingRequestRow => ({ peerText: 'thinkcentre', peer: PEER, shell: 'sh', command, countText: '1 time', firstSeenText: '1 min ago', lastSeenText: '1 min ago', nextCommand: `machine admin allow desktop --shell sh -- ${command}`, nextWhere: '', ...(inputDecl !== undefined ? { inputDecl } : {}) });

  it('the Command cell carries the badge of the row that declared stdin, and only that row', () => {
    render(<AllowRequestsTable rows={[pending('task run x', JSON_64K), pending('ls')]} allow={ALLOW} />);
    const rows = screen.getAllByRole('row');
    const x = rows.find((r) => within(r).queryByText('task run x') !== null) as HTMLElement;
    const ls = rows.find((r) => within(r).queryByText('ls') !== null) as HTMLElement;
    expect(within(x).getByTestId('stdin-badge')).toHaveTextContent('Accepts stdin: json, up to 64 KiB (broad)');
    expect(within(ls).queryByTestId('stdin-badge')).toBeNull();
  });
});

describe('the batch bar', () => {
  const tick = async (command: string, index = 0) => userEvent.click(screen.getAllByRole('checkbox', { name: `Select ${command}` })[index] as HTMLElement);

  it('groups the selection by declaration: one badge per distinct declaration with the number of requests, before the click and in the opened bar', async () => {
    render(
      <HeldRequests
        rows={[row('aaaa1111', 'task run a', { inputDecl: JSON_64K }), row('bbbb2222', 'task run b', { inputDecl: JSON_64K }), row('cccc3333', 'task run c', { inputDecl: TEXT_4K }), row('dddd4444', 'hostname')]}
        allow={ALLOW}
        allowStyle="inline"
      />,
    );
    await tick('task run a');
    await tick('task run b');
    await tick('task run c');
    await tick('hostname');
    const bar = screen.getByRole('region', { name: 'Allow selected requests' });
    const groups = within(bar).getAllByTestId('stdin-group');
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveTextContent('Accepts stdin: json, up to 64 KiB (broad)');
    expect(groups[0]).toHaveTextContent('2 requests');
    expect(groups[1]).toHaveTextContent('Accepts stdin: text, up to 4 KiB');
    expect(groups[1]).toHaveTextContent('1 request');
    await userEvent.click(within(bar).getByRole('button', { name: 'Allow 4 selected' }));
    await within(bar).findByLabelText('Admin passphrase');
    expect(within(bar).getAllByTestId('stdin-group')).toHaveLength(2);
  });

  it('a selection without any declaration shows no group', async () => {
    render(<HeldRequests rows={[row('aaaa1111', 'hostname')]} allow={ALLOW} allowStyle="inline" />);
    await tick('hostname');
    expect(within(screen.getByRole('region', { name: 'Allow selected requests' })).queryByTestId('stdin-group')).toBeNull();
  });
});
