import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DOMAINS_BEFORE_THE_LIST } from '@wadeck-app/machine-webcrypto';
import { createFakeExtensionPort, type FakeExtension } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { APP_CORE_SHELL_GLOBAL } from '../lib/shellApi.js';
import { ExtensionOutdatedBanner } from './ExtensionOutdatedBanner.js';

// The banner of an extension older than the page: plain words, the steps (a button that updates the folder, then what only Chrome can do), a Check again that re-reads the build.

const FOLDER = 'C:\\Users\\me\\.config\\machine\\signer-extension';
const OLD = '2026.12.22-66-aaaaaaaa';
const NEW = '2026.12.24-80-bbbbbbbb';

let fake: FakeExtension;
let install: Record<string, unknown>;
let asked: Array<{ url: string; body?: unknown }>;
let refreshAnswer: unknown;

beforeEach(async () => {
  asked = [];
  install = { outFolder: FOLDER, expectedVersion: NEW, installedVersion: OLD, canRefresh: true };
  refreshAnswer = { ok: true, folder: FOLDER, version: NEW, previousVersion: OLD };
  Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, {
    elevate: async () => undefined,
    fetcher: async (url: string, _p?: unknown, body?: unknown) => {
      asked.push({ url, body });
      if (url === 'GET /api/modules/machine/extension-install') return install;
      if (url === 'POST /api/modules/machine/extension-refresh') {
        if (refreshAnswer instanceof Error) throw refreshAnswer;
        return refreshAnswer;
      }
      throw new Error(`unexpected ${url}`);
    },
  });
  fake = await createFakeExtensionPort({ behavior: { extVersion: OLD, domains: [...DOMAINS_BEFORE_THE_LIST], signs: [...DOMAINS_BEFORE_THE_LIST] } });
  signerRoute.reset();
  signerRoute.setPort(fake);
  signerRoute.setEnabled(true);
  await signerRoute.check();
  await signerRoute.loadInstall();
});
afterEach(() => {
  signerRoute.reset();
  Reflect.deleteProperty(globalThis, APP_CORE_SHELL_GLOBAL);
});

describe('ExtensionOutdatedBanner', () => {
  it('says in plain words that the extension is out of date, with both builds and what it cannot do', () => {
    render(<ExtensionOutdatedBanner />);
    const banner = screen.getByTestId('extension-outdated');
    expect(banner).toHaveTextContent(`Your signer extension is out of date (build ${OLD}, needed ${NEW}).`);
    expect(banner).toHaveTextContent(/reading the policy of a machine/);
    expect(banner).not.toHaveTextContent(/unknown-domain|machine\/policy-read\/v1/);
  });

  it('shows the three things only the person can do, all copyable: the folder, chrome://extensions, the Reload click; no command to type', () => {
    render(<ExtensionOutdatedBanner />);
    const banner = screen.getByTestId('extension-outdated');
    expect(within(banner).getByText(FOLDER)).toBeInTheDocument();
    expect(within(banner).getByText('chrome://extensions')).toBeInTheDocument();
    expect(banner).toHaveTextContent(/click Reload on the Machine signer card/i);
    expect(within(banner).getAllByRole('button', { name: /^Copy/ }).length).toBeGreaterThanOrEqual(2);
    expect(banner).not.toHaveTextContent(/build\.mjs|npm install|node /);
  });

  it('Update the extension asks the module with this page origin, then says the folder holds the new build and that the Reload is next', async () => {
    render(<ExtensionOutdatedBanner />);
    await userEvent.click(screen.getByRole('button', { name: 'Update the extension' }));
    await waitFor(() => expect(screen.getByTestId('extension-outdated')).toHaveTextContent(`The extension folder now holds build ${NEW}`));
    expect(asked.find((a) => a.url.startsWith('POST'))?.body).toEqual({ origin: window.location.origin });
    expect(screen.getByTestId('extension-outdated')).toHaveTextContent(/Now reload it/i);
  });

  it('a refused update shows the cause and fix of the module, nothing is claimed done', async () => {
    refreshAnswer = new Error('this install ships no prebuilt extension: reinstall machine (machine cli update)');
    render(<ExtensionOutdatedBanner />);
    await userEvent.click(screen.getByRole('button', { name: 'Update the extension' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/ships no prebuilt extension: reinstall machine/));
    expect(screen.getByTestId('extension-outdated')).not.toHaveTextContent(/folder now holds/);
  });

  it('a module that cannot refresh says why instead of a dead button', async () => {
    install = { outFolder: FOLDER, canRefresh: false, refreshProblem: 'no prebuilt extension and no repository: update machine' };
    await signerRoute.refreshInstall();
    render(<ExtensionOutdatedBanner />);
    expect(screen.queryByRole('button', { name: 'Update the extension' })).toBeNull();
    expect(screen.getByTestId('extension-outdated')).toHaveTextContent('no prebuilt extension and no repository: update machine');
  });

  it('the technical details are folded under Show more', async () => {
    signerRoute.reportRefusedDomain('machine/policy-read/v1');
    render(<ExtensionOutdatedBanner technical="The extension refused the request (unknown-domain): domain machine/policy-read/v1 is not signed" />);
    const more = screen.getByRole('button', { name: 'Show more' });
    expect(screen.queryByText(/refused the request \(unknown-domain\)/)).toBeNull();
    await userEvent.click(more);
    expect(screen.getByText(/refused the request \(unknown-domain\)/)).toBeInTheDocument();
  });

  it('Check again re-reads the build: the banner goes when the extension is current', async () => {
    const { rerender } = render(<ExtensionOutdatedBanner />);
    expect(screen.getByTestId('extension-outdated')).toBeInTheDocument();
    // The person reloaded the extension: it now reports every domain of the page.
    fake.behavior.domains = undefined;
    fake.behavior.signs = undefined;
    const { SIGNER_DOMAINS } = await import('@wadeck-app/machine-webcrypto');
    fake.behavior.domains = [...SIGNER_DOMAINS];
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(signerRoute.snapshot().detection?.status?.domains).toHaveLength(SIGNER_DOMAINS.length));
    rerender(<ExtensionOutdatedBanner />);
    expect(screen.queryByTestId('extension-outdated')).toBeNull();
  });
});

describe('ExtensionOutdatedBanner: one full banner per page', () => {
  it('a version-only banner states build and needed once (title), not again in a detail line', () => {
    render(<ExtensionOutdatedBanner versionDetail={`your extension is ${OLD}, this page expects ${NEW}`} />);
    const text = screen.getByTestId('extension-outdated').textContent ?? '';
    expect(text.split(OLD).length - 1).toBeLessThanOrEqual(2);
    expect(text).not.toContain('this page expects');
  });

  it('yielding banner alone on the page draws the full steps', () => {
    render(<ExtensionOutdatedBanner yieldToFullBanner />);
    expect(screen.getByText(/Click Reload on the Machine signer card/)).toBeInTheDocument();
  });

  it('yielding banner next to a full one draws a compact line with the single Update action and Check again, no steps', async () => {
    render(
      <>
        <ExtensionOutdatedBanner />
        <div data-testid="dialog">
          <ExtensionOutdatedBanner yieldToFullBanner />
        </div>
      </>,
    );
    const dialog = within(screen.getByTestId('dialog'));
    expect(screen.getAllByText(/Click Reload on the Machine signer card/)).toHaveLength(1);
    expect(dialog.getByTestId('extension-outdated-compact')).toHaveTextContent(`build ${OLD}, needed ${NEW}`);
    expect(dialog.queryByText(FOLDER)).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Update the extension' }));
    await waitFor(() => expect(asked.some((a) => a.url.startsWith('POST'))).toBe(true));
    expect(dialog.getByRole('button', { name: 'Check again' })).toBeEnabled();
  });

  it('the compact line becomes the full banner when the other one leaves', () => {
    const { rerender } = render(
      <>
        <ExtensionOutdatedBanner />
        <ExtensionOutdatedBanner yieldToFullBanner />
      </>,
    );
    expect(screen.getByTestId('extension-outdated-compact')).toBeInTheDocument();
    rerender(<ExtensionOutdatedBanner yieldToFullBanner />);
    expect(screen.queryByTestId('extension-outdated-compact')).toBeNull();
    expect(screen.getByText(/Click Reload on the Machine signer card/)).toBeInTheDocument();
  });
});

describe('ExtensionOutdatedBanner: the folder already holds the needed build', () => {
  it('says only the Reload is left, without a press on Update', async () => {
    install = { outFolder: FOLDER, expectedVersion: NEW, installedVersion: NEW, canRefresh: true };
    await signerRoute.refreshInstall();
    render(<ExtensionOutdatedBanner />);
    expect(screen.getByTestId('extension-outdated')).toHaveTextContent(`The extension folder now holds build ${NEW}. Now reload it`);
  });
});
