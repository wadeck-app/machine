import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeExtensionPort } from '../lib/signer/fakePort.js';
import { PortError, type ExtensionPort } from '../lib/signer/port.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { APP_CORE_SHELL_GLOBAL } from '../lib/shellApi.js';
import { ExtensionStatus } from './ExtensionStatus.js';

// The one permanent place that says whether the signer extension is there (the pages that sign): a badge, the switch of the route, and the
// install steps behind "Install the extension". It asks the extension itself, with the route ON or OFF.

const absentPort = (code: 'no-extension' | 'chrome-error' = 'no-extension'): ExtensionPort => ({
  send: () => Promise.reject(new PortError(code, 'x')),
  detect: async () => ({ state: code === 'no-extension' ? 'absent' : 'unknown', code, reason: code === 'no-extension' ? 'this browser has no extension with the expected id' : 'chrome said: boom' }),
});

beforeEach(() => {
  signerRoute.reset();
});
afterEach(() => {
  signerRoute.reset();
  Reflect.deleteProperty(globalThis, APP_CORE_SHELL_GLOBAL);
});

const shellAnswers = (answer: unknown): string[] => {
  const asked: string[] = [];
  Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, { elevate: async () => {}, fetcher: async (url: string) => { asked.push(url); return answer; } });
  return asked;
};

const draw = () => render(<ExtensionStatus />);

describe('ExtensionStatus', () => {
  // #332: ONE compact line (label, state, switch, a small Install disclosure); the reason is inside the fold, not a line of its own.
  it('route OFF, extension absent: Not installed on one line with an Install disclosure that holds the reason and the steps', async () => {
    signerRoute.setPort(absentPort());
    draw();
    const status = await screen.findByTestId('extension-status');
    await waitFor(() => expect(status).toHaveTextContent('Not installed'));
    const install = screen.getByRole('button', { name: 'Install' });
    expect(install).toHaveAttribute('aria-expanded', 'false');
    // Same row as the badge and the switch.
    const row = install.parentElement as HTMLElement;
    expect(row).toContainElement(screen.getByText('Not installed'));
    expect(row).toContainElement(screen.getByRole('switch', { name: /Sign with the extension/ }));
    // Nothing else is drawn until the fold is opened: no muted reason line, no steps.
    expect(status).not.toHaveTextContent('This browser has no extension with the expected id');
    expect(screen.queryByText(/chrome:\/\/extensions/)).toBeNull();
    await userEvent.click(install);
    expect(install).toHaveAttribute('aria-expanded', 'true');
    expect(status).toHaveTextContent('This browser has no extension with the expected id.');
    expect(screen.getByText(/chrome:\/\/extensions/)).toBeInTheDocument();
  });

  it('the Install fold has a Check again button that asks the extension again (step 4 says so)', async () => {
    let detects = 0;
    signerRoute.setPort({ send: () => Promise.reject(new PortError('no-extension', 'x')), detect: async () => { detects += 1; return { state: 'absent', code: 'no-extension', reason: 'this browser has no extension with the expected id' }; } });
    draw();
    await userEvent.click(await screen.findByRole('button', { name: 'Install' }));
    await waitFor(() => expect(detects).toBeGreaterThan(0));
    const before = detects;
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(detects).toBeGreaterThan(before));
  });

  it('says why when the detection fails for another reason than absence, inside the Install fold', async () => {
    signerRoute.setPort(absentPort('chrome-error'));
    draw();
    await userEvent.click(await screen.findByRole('button', { name: 'Install' }));
    expect(await screen.findByText(/Chrome said: boom/)).toBeInTheDocument();
  });

  it('extension present and paired: Paired, no Install fold', async () => {
    signerRoute.setPort(await createFakeExtensionPort());
    draw();
    await waitFor(() => expect(screen.getByTestId('extension-status')).toHaveTextContent('Paired'));
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
  });

  // The popup tells the human to press Pair on the page: the button is on the always-visible line and proposes the pinned key without any dialog.
  it('extension present and not paired: Pair on the line proposes the pinned admin key (self found in /machines), then the badge says Paired', async () => {
    const fake = await createFakeExtensionPort();
    fake.behavior.paired = false;
    signerRoute.setPort(fake);
    const asked: string[] = [];
    Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, {
      elevate: async () => {},
      fetcher: async (url: string) => {
        asked.push(url);
        if (url === 'GET /api/modules/machine/machines') return { machines: [{ uuid: 'peer-1', name: 'peer', self: false }, { uuid: 'self-1', name: 'desk', self: true }] };
        if (url === 'GET /api/modules/machine/allow/self-1') return { ok: true, target: { uuid: 'self-1', name: 'desk' }, toSelf: true, policyMode: 'admin', adminKeyId: fake.keyId, adminPublicKey: fake.publicKey, current: null, source: 'x', delivery: 'install' };
        throw new Error(`unexpected ${url}`);
      },
    });
    draw();
    const status = await screen.findByTestId('extension-status');
    await waitFor(() => expect(status).toHaveTextContent('Installed, not paired'));
    await userEvent.click(screen.getByRole('button', { name: 'Pair' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Pair' })).toBeNull());
    expect(status).not.toHaveTextContent('not paired');
    expect(fake.received.filter((m) => (m as { type: string }).type === 'pair')).toEqual([{ v: 1, type: 'pair', adminKeyId: fake.keyId, adminPublicKey: fake.publicKey }]);
    expect(asked).toEqual(['GET /api/modules/machine/machines', 'GET /api/modules/machine/allow/self-1']);
  });

  it('a Pair that fails says why on the line and keeps the button', async () => {
    const fake = await createFakeExtensionPort();
    fake.behavior.paired = false;
    signerRoute.setPort(fake);
    Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, { elevate: async () => {}, fetcher: async () => { throw new Error('daemon down'); } });
    draw();
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }));
    expect(await screen.findByText(/daemon down/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pair' })).toBeInTheDocument();
  });

  it('the switch turns the extension route on and off (the one setting of the signing dialogs)', async () => {
    signerRoute.setPort(absentPort());
    draw();
    const sw = await screen.findByRole('switch', { name: /Sign with the extension/ });
    expect(sw).not.toBeChecked();
    await userEvent.click(sw);
    expect(signerRoute.enabled()).toBe(true);
    await waitFor(() => expect(screen.getByRole('switch', { name: /Sign with the extension/ })).toBeChecked());
  });

  describe('install folder from GET /extension-install', () => {
    const open = async () => {
      signerRoute.setPort(absentPort());
      draw();
      await userEvent.click(await screen.findByRole('button', { name: 'Install' }));
    };

    it('repoRoot known: absolute build command and the absolute folder to load, asked once', async () => {
      const asked = shellAnswers({ outFolder: 'C:/cfg/signer-extension', repoRoot: 'C:/src/machine' });
      await open();
      await waitFor(() => expect(screen.getByText(/build\.mjs" --origin .* --out "C:\/cfg\/signer-extension"/)).toBeInTheDocument());
      expect(screen.getByText(/C:\/src\/machine\/packages\/machine-signer-extension\/scripts\/build\.mjs/)).toBeInTheDocument();
      expect(screen.getByText('C:/cfg/signer-extension')).toBeInTheDocument();
      expect(screen.queryByText(/Open a terminal/)).toBeNull();
      expect(asked).toEqual(['GET /api/modules/machine/extension-install']);
    });

    it('repoRoot unknown: names the clone in step 1, the --out stays absolute', async () => {
      shellAnswers({ outFolder: 'C:/cfg/signer-extension' });
      await open();
      expect(await screen.findByText('1. Build in your machine repo clone (other page address: edit --origin):')).toBeInTheDocument();
      expect(screen.getByText(/node "packages\/machine-signer-extension\/scripts\/build\.mjs" --origin .* --out "C:\/cfg\/signer-extension"/)).toBeInTheDocument();
    });

    it('the module does not answer: a visible warning names the cause and the fix, no invented folder', async () => {
      await open();
      expect(await screen.findByText(/Install folder unknown: the machine module did not say where to install \(the app-core shell does not provide appFetcher\(\)/)).toBeInTheDocument();
      expect(screen.getByText(/check that the module is running and up to date/)).toBeInTheDocument();
      expect(screen.queryByText(/signer-extension"/)).toBeNull();
    });
  });
});
