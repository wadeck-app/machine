import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeExtensionPort } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { APP_CORE_SHELL_GLOBAL } from '../lib/shellApi.js';
import { ExtensionPairPanel } from './ExtensionPairPanel.js';

beforeEach(() => signerRoute.reset());
afterEach(() => {
  signerRoute.reset();
  Reflect.deleteProperty(globalThis, APP_CORE_SHELL_GLOBAL);
});

describe('ExtensionPairPanel', () => {
  it('Pair reads the encrypted key file (GET /admin-key) and sends it with the proposal: the passphrase is the only human step', async () => {
    const fake = await createFakeExtensionPort({ behavior: { paired: false } });
    signerRoute.setPort(fake);
    const asked: string[] = [];
    Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, { elevate: async () => {}, fetcher: async (url: string) => { asked.push(url); return { file: fake.keyFile }; } });
    render(<ExtensionPairPanel identity={{ adminKeyId: fake.keyId, adminPublicKey: fake.publicKey }} />);
    await userEvent.click(await screen.findByRole('button', { name: /Pair/ }));
    await waitFor(() => expect(fake.behavior.paired).toBe(true));
    expect(asked).toEqual(['GET /api/modules/machine/admin-key']);
    expect(fake.received.find((m) => (m as { type: string }).type === 'pair')).toEqual({ v: 1, type: 'pair', adminKeyId: fake.keyId, adminPublicKey: fake.publicKey, keyFile: fake.keyFile });
  });

  it('the key file cannot be read: the error is shown and no pair message is sent', async () => {
    const fake = await createFakeExtensionPort({ behavior: { paired: false } });
    signerRoute.setPort(fake);
    Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, { elevate: async () => {}, fetcher: async () => { throw new Error('this machine holds no admin key file'); } });
    render(<ExtensionPairPanel identity={{ adminKeyId: fake.keyId, adminPublicKey: fake.publicKey }} />);
    await userEvent.click(await screen.findByRole('button', { name: /Pair/ }));
    expect(await screen.findByText(/no admin key file/)).toBeInTheDocument();
    expect(fake.received.filter((m) => (m as { type: string }).type === 'pair')).toEqual([]);
  });
});
