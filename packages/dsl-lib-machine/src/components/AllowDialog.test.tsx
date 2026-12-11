import { encryptAdminKey, generateSigningKeyPair, keyId } from '@wadeck-app/machine-core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { shellAllowApi } from '../lib/allowFlow.js';
import { AllowDialog } from './AllowDialog.js';
import type { PendingRequestRow } from './AllowRequestsTable.js';
import { hoverTip } from '../testTooltip.js';

// The confirmation of ONE Allow is small (decision 124): the command in the title, one muted line, ONE select, ONE sentence of consequence, the passphrase only when the key
// is locked, Cancel and the primary button. Everything else is in ONE folded Details. A coloured box exists only for an error.

const PASSPHRASE = 'correct horse battery staple 7391';
const SELF = '22222222-2222-4222-8222-222222222222';
const PEER = '11111111-1111-4111-8111-111111111111';
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const LONG = 'find /var/log -type f -name "*.log" -mtime +30 -size +100M -print0 | xargs -0 ls -l | sort -k5 -n | tail -n 20 && echo done-with-the-report';

const row = (command: string): PendingRequestRow => ({ peerText: 'midgard2', peer: PEER, shell: 'cmd', command, countText: '1 time', firstSeenText: '1 min ago', lastSeenText: '1 min ago', nextCommand: `machine admin allow desktop -- ${command}`, nextWhere: '' });
const ALLOW = { available: true, machine: { uuid: SELF, name: 'desktop' }, note: '' };
const context = { ok: true, target: { uuid: SELF, name: 'desktop' }, toSelf: true, policyMode: 'admin', adminKeyId: keyId(admin.publicKey), adminPublicKey: admin.publicKey, current: null, source: 'installed on this machine', delivery: 'install' };

beforeEach(() => {
  const fetcher = async (url: string) => {
    if (url === `GET /api/modules/machine/allow/${SELF}`) return context;
    if (url === 'GET /api/modules/machine/admin-key') return { file: keyFile };
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate: vi.fn(async () => undefined), fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  adminKeyHolder.lock();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const open = async (command: string) => {
  // The row Allow of the tables no longer opens this dialog (the lifetime is the dropdown of the header); the dialog stays for the held cards in Dialog style.
  render(<AllowDialog row={row(command)} machine={ALLOW.machine} api={shellAllowApi()} onClose={() => undefined} onDone={() => undefined} />);
  // The dialog is replaced when the policy is read (loading, then the question): take it once the passphrase is there.
  await screen.findByLabelText('Admin passphrase');
  return screen.getByRole('dialog');
};

describe('the Allow confirmation is small', () => {
  it('has the command in the title, ONE muted line, ONE select, ONE sentence, the passphrase, a closed Details, Cancel and the primary button: nothing else', async () => {
    const dialog = await open('ls');
    expect(screen.getByRole('dialog', { name: 'Allow ls on desktop?' })).toBe(dialog);
    expect(within(dialog).getByText('Asked by midgard2 (1 time), shell cmd.')).toBeInTheDocument();
    // The lifetime is the ONLY choice of the request (the keep-unlocked time of the key is in Details).
    expect(within(dialog).getByLabelText('How long?')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('combobox')).toHaveLength(1);
    expect(within(dialog).getByText('Every trusted peer may then run exactly this command on desktop until you remove it.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign and allow' })).toBeInTheDocument();
    // No boxed read-only field, no duplicate lifetime, no coloured notice.
    for (const gone of ['Machine', 'Shell', 'Command', 'Asked by', 'Lifetime']) {
      expect(within(dialog).queryByText(gone)).toBeNull();
    }
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(within(dialog).queryByRole('status')).toBeNull();
    expect(dialog.querySelectorAll('[class*="bg-warning"], [class*="bg-info"], [class*="bg-danger"], [class*="bg-success"]')).toHaveLength(0);
    expect(dialog).not.toHaveTextContent(/Policy version|widens what peers|Signed here|No passphrase needed|67 commands/);
  });

  it('keeps every security fact one click away in Details: version, scope, delivery, shell and machine', async () => {
    const dialog = await open('ls');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Details' }));
    expect(dialog).toHaveTextContent('Policy version 0 -> 1');
    expect(dialog).toHaveTextContent(/Every trusted peer may then run 1 command on desktop/);
    expect(dialog).toHaveTextContent(/Signed here, then installed on desktop/);
    expect(dialog).toHaveTextContent(/Machine: desktop/);
    expect(dialog).toHaveTextContent(/Shell: cmd/);
  });

  it('the sentence follows the select: once, a duration, permanent', async () => {
    const dialog = await open('ls');
    const select = within(dialog).getByLabelText('How long?');
    await userEvent.selectOptions(select, 'once');
    expect(dialog).toHaveTextContent(/exactly this command on desktop once \(the next matching call, from any peer, uses it up\)\./);
    await userEvent.selectOptions(select, '15m');
    expect(dialog).toHaveTextContent(/exactly this command on desktop until [0-9]{2}:[0-9]{2} \(in 1[45] min\)\./);
    await userEvent.selectOptions(select, 'permanent');
    expect(dialog).toHaveTextContent(/exactly this command on desktop until you remove it\./);
  });

  it('a long command is shown ONCE, whole, in a bounded monospace block; the title carries a cut copy with the whole one as its tooltip', async () => {
    const dialog = await open(LONG);
    expect(within(dialog).getAllByText(LONG)).toHaveLength(1);
    const block = within(dialog).getByTestId('allow-command');
    expect(block).toHaveTextContent(LONG);
    expect(block.className).toMatch(/max-h-/);
    expect(within(block).getByText(LONG).className).toContain('font-mono');
    const heading = within(dialog).getByRole('heading');
    expect(heading.textContent ?? '').not.toContain(LONG);
    expect(await hoverTip(heading.querySelector('.truncate') as Element)).toBe(LONG);
  });

  it('a short command has no separate block: it is in the title only', async () => {
    const dialog = await open('ls');
    expect(within(dialog).queryByTestId('allow-command')).toBeNull();
  });

  it('unlocked: no passphrase field, no "No passphrase needed" box, no key bar: the primary button simply works', async () => {
    adminKeyHolder.hold({ privateKey: {} as CryptoKey, publicKeyRaw: new Uint8Array(32), publicKey: 'p', keyId: 'k'.repeat(32), lock: () => undefined, isLocked: () => false });
    render(<AllowDialog row={row('ls')} machine={ALLOW.machine} api={shellAllowApi()} onClose={() => undefined} onDone={() => undefined} />);
    await screen.findByText(/Every trusted peer may then run/);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByLabelText('Admin passphrase')).toBeNull();
    expect(dialog).not.toHaveTextContent(/No passphrase needed|Admin key unlocked/);
    expect(within(dialog).getByRole('button', { name: 'Sign and allow' })).toBeEnabled();
  });
});
