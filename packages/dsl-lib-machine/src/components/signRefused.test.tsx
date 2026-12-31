// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { POLICY_DOMAIN } from '@wadeck-app/machine-webcrypto';
import { reportAdminFailure } from '../lib/adminFailure.js';
import type { AllowApi } from '../lib/allowFlow.js';
import { createExtensionBodySigner } from '../lib/signer/bodySigner.js';
import type { ExtensionPort } from '../lib/signer/port.js';
import { ErrorNotice } from './ErrorNotice.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { createFakeExtensionPort } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';

// MACH-338: a deliberate Refuse is one neutral line, not a failure; a timeout stays an error that says what to do.

afterEach(cleanup);

const failureOf = async (said: string): Promise<Error> => {
  const port: ExtensionPort = { send: () => Promise.resolve({ ok: false, code: 'declined', message: said }), detect: () => Promise.reject(new Error('not used')) };
  return createExtensionBodySigner(port, { adminKeyId: 'a'.repeat(32), adminPublicKey: 'k' }).signBody(POLICY_DOMAIN, {}).then(() => { throw new Error('signed'); }, (e: Error) => e);
};
const reported: unknown[] = [];
const api = { post: async (_path: string, body: unknown) => void reported.push(body) } as unknown as AllowApi;

describe('a deliberate Refuse', () => {
  it('is exactly one line, with no audit report and no audit paragraph', async () => {
    const error = await failureOf('refused in the extension window: nothing was signed');
    expect(error.message).toBe('Refused. Nothing was signed.');
    expect(await reportAdminFailure(api, { action: 'allow' }, error, 'sign')).toBeUndefined();
    expect(reported).toEqual([]);
  });

  it('is drawn neutral, not as an alert', () => {
    render(<ErrorNotice message="Refused. Nothing was signed." />);
    expect(screen.getByText('Refused. Nothing was signed.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the dialog never falls back to the passphrase silently', () => {
  afterEach(() => signerRoute.reset());
  const open = () => render(<ConfirmSignModal title="Allow" details={[]} warning="" confirmLabel="Sign and allow" extensionSigning onConfirm={() => undefined} onCancel={() => undefined} />);

  it('installed and paired, never switched on: no passphrase field, "Review in extension"', async () => {
    signerRoute.setPort(await createFakeExtensionPort());
    open();
    expect(await screen.findByRole('button', { name: 'Review in extension' })).toBeTruthy();
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it('installed but not paired: the passphrase field, and the dialog says why', async () => {
    signerRoute.setPort(await createFakeExtensionPort({ behavior: { paired: false } }));
    open();
    expect(await screen.findByText(/installed but not paired with this page/)).toBeTruthy();
    expect(document.querySelector('input[type="password"]')).not.toBeNull();
  });
});

describe('nobody answered', () => {
  it('stays an error: punctuated, said once, with the action', async () => {
    const error = await failureOf('no one answered in the extension window within 2 minutes: nothing was signed. Ask again, then click Sign or Refuse in the extension window');
    const plain = error.message.split('\n')[0];
    expect(plain).toBe('Nothing was signed. No one answered in the extension window within 2 minutes. Press the button again, then click Sign or Refuse in the extension window.');
  });
});
