import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EXTENSION_ID } from '@wadeck-app/machine-webcrypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeExtensionPort, type FakeExtension } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { HeaderActionsHost } from '../testHeaderActions.js';
import { describedTip } from '../testTooltip.js';
import { AllowRequestsTable, type PendingRequestRow } from './AllowRequestsTable.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { ExtensionKeyChip, EXTENSION_CHIP_TIP } from './ExtensionKeyChip.js';

// The Allow of a row with `signOnlyWithExtension` ON (the panel under the table: the lifetime is the dropdown, there is no dialog) and a fake extension (E2 parser and summary, real signature): no passphrase field anywhere, the state of the
// extension instead, a blocking notice with the install steps when it is absent. The setting OFF is the existing AllowDialog.test.tsx, untouched.

const SELF = '22222222-2222-4222-8222-222222222222';
const PEER = '11111111-1111-4111-8111-111111111111';
const row = (command: string): PendingRequestRow => ({ peerText: 'midgard2', peer: PEER, shell: 'cmd', command, countText: '1 time', firstSeenText: '1 min ago', lastSeenText: '1 min ago', nextCommand: `machine admin allow desktop -- ${command}`, nextWhere: '' });
const ALLOW = { available: true, machine: { uuid: SELF, name: 'desktop' }, note: '' };

let fake: FakeExtension;
let posts: unknown[];

beforeEach(async () => {
  posts = [];
  fake = await createFakeExtensionPort();
  signerRoute.reset();
  signerRoute.setPort(fake);
  signerRoute.setEnabled(true);
  const context = { ok: true, target: { uuid: SELF, name: 'desktop' }, toSelf: true, policyMode: 'admin', adminKeyId: fake.keyId, adminPublicKey: fake.publicKey, current: null, source: 'installed on this machine', delivery: 'install' };
  const fetcher = async (url: string, _p?: unknown, body?: unknown) => {
    if (url === `GET /api/modules/machine/allow/${SELF}`) return context;
    if (url === 'POST /api/modules/machine/allow') {
      posts.push(body);
      return { ok: true, target: { uuid: SELF, name: 'desktop' }, version: 1, delivery: 'installed' };
    }
    // The key file is never read on the extension route: any other call is a failure of the test.
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate: vi.fn(async () => undefined), fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  signerRoute.reset();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const open = async () => {
  render(<AllowRequestsTable rows={[row('ls')]} allow={ALLOW} />);
  await userEvent.click(screen.getByRole('button', { name: 'Allow ls' }));
  await screen.findByText('Allow ls on desktop for Once');
  // The panel is not a dialog: the whole page is searched.
  return document.body;
};

describe('Allow with the extension present', () => {
  it('has NO passphrase field, says the key state, and the primary button reads Sign with extension', async () => {
    const dialog = await open();
    const sign = await within(dialog).findByRole('button', { name: 'Sign with extension' });
    expect(within(dialog).queryByLabelText('Admin passphrase')).toBeNull();
    expect(within(dialog).queryByText('Keep unlocked for')).toBeNull();
    expect(within(dialog).getByTestId('signer-present')).toHaveTextContent('The key is unlocked in the extension');
    expect(sign).toBeEnabled();
    expect(fake.received.map((m) => (m as { type: string }).type)).toEqual(['status']);
  });

  it('a locked key is said, and the passphrase is still not asked here', async () => {
    fake.behavior.unlocked = false;
    const dialog = await open();
    await within(dialog).findByRole('button', { name: 'Sign with extension' });
    expect(within(dialog).getByTestId('signer-present')).toHaveTextContent('The key is locked. The extension asks for the passphrase in its own window');
    expect(within(dialog).queryByLabelText('Admin passphrase')).toBeNull();
  });

  it('signs: the signed policy is posted and the page never sent anything but { domain, body }', async () => {
    const onDone = vi.fn();
    render(<AllowRequestsTable rows={[row('ls')]} allow={ALLOW} />);
    await userEvent.click(screen.getByRole('button', { name: 'Allow ls' }));
    await screen.findByText('Allow ls on desktop for Once');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign with extension' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(fake.shown).toHaveLength(1);
    const sign = fake.received.find((m) => (m as { type: string }).type === 'sign') as Record<string, unknown>;
    expect(Object.keys(sign).sort()).toEqual(['adminKeyId', 'body', 'domain', 'type', 'v']);
    void onDone;
  });

  it('the user refuses in the extension popup: the dialog shows the reason and nothing is posted', async () => {
    fake.behavior.popup = 'refuse';
    fake.behavior.refuseReason = 'Not what I wanted';
    const dialog = await open();
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Sign with extension' }));
    expect(await within(dialog).findByText(/Nothing was signed\. The extension says: Not what I wanted/)).toBeInTheDocument();
    expect(posts).toEqual([]);
  });
});

describe('Allow with the extension installed but not paired', () => {
  beforeEach(() => {
    fake.behavior.paired = false;
  });

  it('shows the pairing steps and Pair the extension INSTEAD of Sign; no passphrase field; Sign stays disabled', async () => {
    const dialog = await open();
    expect(await within(dialog).findByTestId('signer-unpaired')).toBeInTheDocument();
    expect(within(dialog).getByText(/installed but not paired with this page/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Admin passphrase')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Sign with extension' })).toBeDisabled();
  });

  it('Pair the extension sends ONE pair message with the pinned key (no passphrase field) and the dialog then offers Sign', async () => {
    const dialog = await open();
    const pairButtons = [await within(dialog).findByRole('button', { name: 'Pair the extension' })];
    await userEvent.click(pairButtons[pairButtons.length - 1] as HTMLElement);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Sign with extension' })).toBeEnabled());
    const pair = fake.received.filter((m) => (m as { type: string }).type === 'pair');
    expect(pair).toEqual([{ v: 1, type: 'pair', adminKeyId: fake.keyId, adminPublicKey: fake.publicKey }]);
  });

  it('a refused pairing is said with the way to retry and the dialog stays on the pairing panel', async () => {
    fake.behavior.pairWindow = 'cancel';
    const dialog = await open();
    const pairButtons = [await within(dialog).findByRole('button', { name: 'Pair the extension' })];
    await userEvent.click(pairButtons[pairButtons.length - 1] as HTMLElement);
    expect(await within(dialog).findByText(/Nothing was paired\./)).toBeInTheDocument();
    expect(within(dialog).getByTestId('signer-unpaired')).toBeInTheDocument();
  });
});

describe('Allow with the extension absent', () => {
  beforeEach(() => {
    fake.behavior.installed = false;
  });

  it('shows the blocking notice where the passphrase field was, no passphrase field, no way to sign', async () => {
    const dialog = await open();
    expect(await within(dialog).findByText('Signing needs the Machine signer extension, which this browser does not report')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Admin passphrase')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Sign with extension' })).toBeDisabled();
    expect(within(dialog).getByText(/machine admin allow <machine> -- <command>/)).toBeInTheDocument();
  });

  it('one install action unfolds the steps: build for this page address, Chrome steps, the id to expect; without an answer of the module a warning says why', async () => {
    const dialog = await open();
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Install the extension' }));
    expect(within(dialog).getByText(new RegExp(`--origin ${window.location.origin.replace(/[.]/g, '\\.')}`))).toBeInTheDocument();
    expect(within(dialog).getByText(/2\. Open chrome:\/\/extensions in Chrome, turn on Developer mode/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Install folder unknown: the machine module did not say where to install/)).toBeInTheDocument();
    expect(within(dialog).getByText('3. Press Load unpacked and choose the folder you built into.')).toBeInTheDocument();
    expect(within(dialog).getByText(new RegExp(`must be ${EXTENSION_ID}`))).toBeInTheDocument();
    expect(dialog.querySelector('a[href*="chrome.google.com"], a[href*="chromewebstore"]')).toBeNull();
  });

  it('the folder given by the owner is the one in step 3', async () => {
    signerRoute.setExtensionFolder('C:/tools/machine/extension');
    const dialog = await open();
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Install the extension' }));
    expect(within(dialog).getByText('3. Press Load unpacked and choose this folder:')).toBeInTheDocument();
    expect(within(dialog).getByText('C:/tools/machine/extension')).toBeInTheDocument();
  });

  it('Check again asks the extension again, without a reload: once it is there the notice gives way to Sign with extension', async () => {
    const dialog = await open();
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Check again' }));
    expect(await within(dialog).findByTestId('signer-absent')).toBeInTheDocument();
    fake.behavior.installed = true;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    expect(await within(dialog).findByRole('button', { name: 'Sign with extension' })).toBeEnabled();
    expect(within(dialog).queryByTestId('signer-absent')).toBeNull();
  });

  it('an extension that answers wrongly is a different, loud notice (unknown), not the absent one', async () => {
    fake.behavior.installed = true;
    fake.behavior.protocolVersion = 2;
    const dialog = await open();
    expect(await within(dialog).findByText(/did not answer as expected.*another version of the messages/s)).toBeInTheDocument();
    expect(within(dialog).queryByText('Signing needs the Machine signer extension, which this browser does not report')).toBeNull();
  });
});

describe('an action that cannot use the extension yet, setting ON', () => {
  it('is blocked with the way out, never the passphrase field', async () => {
    render(<ConfirmSignModal title="Revoke" details={[]} warning="" confirmLabel="Sign and revoke" onConfirm={() => undefined} onCancel={() => undefined} />);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/cannot sign with the extension yet/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Admin passphrase')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Sign and revoke' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Turn off signing only with the extension' }));
    expect(await within(dialog).findByLabelText('Admin passphrase')).toBeInTheDocument();
  });
});

describe('the key chip with the extension', () => {
  it('says Unlocked in the extension, no countdown, the tooltip says the extension holds the time, Lock now locks it', async () => {
    render(<HeaderActionsHost><ExtensionKeyChip /></HeaderActionsHost>);
    const label = await screen.findByText('Unlocked in the extension');
    expect(label.textContent).not.toMatch(/\d:\d\d/);
    expect(describedTip(label)).toBe(EXTENSION_CHIP_TIP);
    await act(async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Lock now' }));
    });
    await waitFor(() => expect(screen.queryByText('Unlocked in the extension')).toBeNull());
    expect(fake.behavior.unlocked).toBe(false);
  });

  it('draws nothing while the key is locked', async () => {
    fake.behavior.unlocked = false;
    render(<HeaderActionsHost><ExtensionKeyChip /></HeaderActionsHost>);
    await waitFor(() => expect(fake.received.length).toBeGreaterThan(0));
    expect(screen.queryByText('Unlocked in the extension')).toBeNull();
  });
});
