import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { POLICY_DOMAIN } from '@wadeck-app/machine-webcrypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelPendingExtensionAsks, createExtensionBodySigner } from '../lib/signer/bodySigner.js';
import { createFakeExtensionPort, type FakeExtension } from '../lib/signer/fakePort.js';
import type { ExtensionPort } from '../lib/signer/port.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { EXTENSION_WAIT_HINT_MS } from './ExtensionWaitHint.js';

// MACH-137: while the page waits for the extension window the dialog can be cancelled (Cancel, cross, Escape); the passphrase route keeps Cancel off while it signs.

let fake: FakeExtension;
/** A port that never answers a sign: the extension window never opens. */
let silent: ExtensionPort;
const onCancel = vi.fn();
const modal = (busy: boolean) => <ConfirmSignModal title="Allow 12 requests" details={[]} warning="" confirmLabel="Sign and allow" busy={busy} extensionSigning onConfirm={() => undefined} onCancel={onCancel} />;

beforeEach(async () => {
  onCancel.mockReset();
  fake = await createFakeExtensionPort();
  silent = { send: (m) => ((m as { type: string }).type === 'sign' ? new Promise(() => undefined) : fake.send(m)), detect: () => fake.detect() };
  signerRoute.reset();
  signerRoute.setPort(silent);
  signerRoute.setEnabled(true);
});
afterEach(() => {
  cancelPendingExtensionAsks();
  signerRoute.reset();
  vi.useRealTimers();
});

/** Starts the ask the flow would have started, and returns its outcome. */
function startAsk(): Promise<unknown> {
  const signer = createExtensionBodySigner(silent, { adminKeyId: fake.keyId, adminPublicKey: fake.publicKey });
  return signer.signBody(POLICY_DOMAIN, {} as never).then(() => 'signed', (e: unknown) => e);
}

describe('cancelling while the extension window does not open', () => {
  it('Cancel is enabled and rejects the pending ask with the cancelled error', async () => {
    const outcome = startAsk();
    render(modal(true));
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(cancel).toBeEnabled());
    await userEvent.click(cancel);
    expect(await outcome).toMatchObject({ code: 'cancelled', message: expect.stringMatching(/Nothing was signed/) });
  });

  it('Escape cancels too', async () => {
    const outcome = startAsk();
    render(modal(true));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled());
    await userEvent.keyboard('{Escape}');
    expect(await outcome).toMatchObject({ code: 'cancelled' });
  });

  it('Cancel stays off when nothing waits for the extension any more (the documents are being posted): it could not stop that', async () => {
    render(modal(true));
    await screen.findByText('Waiting for the extension window...');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('with the passphrase route Cancel stays disabled while it signs, and the pending ask is untouched', async () => {
    signerRoute.setEnabled(false);
    const outcome = startAsk();
    render(<ConfirmSignModal title="Allow" details={[]} warning="" confirmLabel="Sign and allow" busy onConfirm={() => undefined} onCancel={onCancel} />);
    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(onCancel).not.toHaveBeenCalled();
    let settled = false;
    void outcome.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);
  });
});

describe('the hint under the spinner', () => {
  it('appears after 8 s of waiting for the extension, not before, with what to do', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    expect(EXTENSION_WAIT_HINT_MS).toBe(8000);
    render(modal(true));
    await screen.findByText('Waiting for the extension window...');
    expect(screen.queryByTestId('extension-wait-hint')).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(EXTENSION_WAIT_HINT_MS - 100);
    });
    expect(screen.queryByTestId('extension-wait-hint')).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    const hint = screen.getByTestId('extension-wait-hint');
    expect(hint).toHaveTextContent(/toolbar/);
    expect(hint).toHaveTextContent(/older than this page: rebuild/);
  });

  it('is not shown on the passphrase route', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signerRoute.setEnabled(false);
    render(<ConfirmSignModal title="Allow" details={[]} warning="" confirmLabel="Sign and allow" busy onConfirm={() => undefined} onCancel={onCancel} />);
    await act(async () => {
      vi.advanceTimersByTime(EXTENSION_WAIT_HINT_MS + 1000);
    });
    expect(screen.queryByTestId('extension-wait-hint')).toBeNull();
  });
});
