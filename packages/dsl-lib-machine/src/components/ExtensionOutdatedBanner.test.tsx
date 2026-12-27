import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DOMAINS_BEFORE_THE_LIST, EXTENSION_ID } from '@wadeck-app/machine-webcrypto';
import { createFakeExtensionPort, type FakeExtension } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { APP_CORE_SHELL_GLOBAL } from '../lib/shellApi.js';
import { ExtensionOutdatedBanner } from './ExtensionOutdatedBanner.js';

// The banner of an extension older than the page: plain words, the steps (a button that updates the folder, then what only Chrome can do), a Check again that re-reads the build.

const ADDRESS = `chrome://extensions/?id=${EXTENSION_ID}`;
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
      if (url === 'GET /api/modules/machine/extension-install') {
        return install;
      }
      if (url === 'POST /api/modules/machine/extension-refresh') {
        if (refreshAnswer instanceof Error) {
          throw refreshAnswer;
        }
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

const openSteps = async () => userEvent.click(screen.getByRole('button', { name: 'Show the steps and the paths' }));

describe('ExtensionOutdatedBanner', () => {
  it('is ONE short line, ONE primary Update and an info button; the steps and the paths are folded by default', () => {
    render(<ExtensionOutdatedBanner />);
    const banner = screen.getByTestId('extension-outdated');
    expect(banner).toHaveTextContent('Signer extension out of date');
    expect(screen.getByRole('button', { name: 'Update the extension' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show the steps and the paths' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('extension-outdated-steps')).toBeNull();
    expect(banner).not.toHaveTextContent(FOLDER);
    expect(banner).not.toHaveTextContent('chrome://extensions');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('the info button expands the 4 steps with both builds and what it cannot do; no command to type', async () => {
    render(<ExtensionOutdatedBanner />);
    await openSteps();
    const banner = screen.getByTestId('extension-outdated');
    expect(screen.getByRole('button', { name: 'Show the steps and the paths' })).toHaveAttribute('aria-expanded', 'true');
    expect(banner).toHaveTextContent(`Your extension is build ${OLD}, this page needs ${NEW}`);
    expect(banner).toHaveTextContent(/reading the policy of a machine/);
    expect(banner).not.toHaveTextContent(/unknown-domain|machine\/policy-read\/v1/);
    for (const n of ['1.', '2.', '3.', '4.']) expect(banner).toHaveTextContent(n);
    expect(within(banner).getByText(FOLDER)).toBeInTheDocument();
    expect(within(banner).getByText(ADDRESS)).toBeInTheDocument();
    expect(within(banner).getAllByRole('button', { name: /^Copy/ }).length).toBeGreaterThanOrEqual(2);
    expect(banner).not.toHaveTextContent(/build\.mjs|npm install|node /);
    await userEvent.click(screen.getByRole('button', { name: 'Show the steps and the paths' }));
    expect(screen.queryByTestId('extension-outdated-steps')).toBeNull();
  });

  it('Update asks the module with this page origin; then the folder-holds line, the exact address with the signer id in a copy block and ONE line saying where to paste it; no link, no other request', async () => {
    render(<ExtensionOutdatedBanner />);
    expect(screen.queryByText(ADDRESS)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Update the extension' }));
    await waitFor(() => expect(screen.getByTestId('extension-outdated')).toHaveTextContent(`The extension folder now holds build ${NEW}`));
    expect(asked.find((a) => a.url.startsWith('POST'))?.body).toEqual({ origin: window.location.origin });
    const banner = screen.getByTestId('extension-outdated');
    expect(within(banner).getByText(ADDRESS)).toBeInTheDocument();
    expect(within(screen.getByTestId('extension-outdated-address')).getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(banner).toHaveTextContent('Paste it in the address bar of Chrome, then click Reload on the Machine signer card');
    expect(screen.queryByRole('link')).toBeNull();
    expect(asked.map((a) => a.url).filter((u) => !u.endsWith('extension-install') && !u.endsWith('extension-refresh'))).toEqual([]);
    expect(screen.getByRole('button', { name: 'Show the steps and the paths' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('a refused update shows the cause and fix of the module, nothing is claimed done, no link', async () => {
    refreshAnswer = new Error('this install ships no prebuilt extension: reinstall machine (machine cli update)');
    render(<ExtensionOutdatedBanner />);
    await userEvent.click(screen.getByRole('button', { name: 'Update the extension' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/ships no prebuilt extension: reinstall machine/));
    expect(screen.getByTestId('extension-outdated')).not.toHaveTextContent(/folder now holds/);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('a module that cannot refresh says why instead of a dead button', async () => {
    install = { outFolder: FOLDER, canRefresh: false, refreshProblem: 'no prebuilt extension and no repository: update machine' };
    await signerRoute.refreshInstall();
    render(<ExtensionOutdatedBanner />);
    expect(screen.queryByRole('button', { name: 'Update the extension' })).toBeNull();
    expect(screen.getByTestId('extension-outdated')).toHaveTextContent('no prebuilt extension and no repository: update machine');
  });

  it('the technical details are folded under Show more, inside the steps', async () => {
    signerRoute.reportRefusedDomain('machine/policy-read/v1');
    render(<ExtensionOutdatedBanner technical="The extension refused the request (unknown-domain): domain machine/policy-read/v1 is not signed" />);
    await openSteps();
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
    expect(text.split(OLD).length - 1).toBeLessThanOrEqual(1);
    expect(text).not.toContain('this page expects');
  });

  it('yielding banner alone on the page draws the full banner (its steps on demand)', async () => {
    render(<ExtensionOutdatedBanner yieldToFullBanner />);
    await openSteps();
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
    expect(screen.queryAllByText(/Click Reload on the Machine signer card/)).toHaveLength(0);
    expect(dialog.getByTestId('extension-outdated-compact')).toHaveTextContent(`build ${OLD}, needed ${NEW}`);
    expect(dialog.queryByText(FOLDER)).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Update the extension' }));
    await waitFor(() => expect(asked.some((a) => a.url.startsWith('POST'))).toBe(true));
    expect(dialog.getByRole('button', { name: 'Check again' })).toBeEnabled();
  });

  it('the compact line becomes the full banner when the other one leaves', async () => {
    const { rerender } = render(
      <>
        <ExtensionOutdatedBanner />
        <ExtensionOutdatedBanner yieldToFullBanner />
      </>,
    );
    expect(screen.getByTestId('extension-outdated-compact')).toBeInTheDocument();
    rerender(<ExtensionOutdatedBanner yieldToFullBanner />);
    expect(screen.queryByTestId('extension-outdated-compact')).toBeNull();
    await openSteps();
    expect(screen.getByText(/Click Reload on the Machine signer card/)).toBeInTheDocument();
  });
});

describe('ExtensionOutdatedBanner: the folder already holds the needed build', () => {
  it('says only the Reload is left, without a press on Update', async () => {
    install = { outFolder: FOLDER, expectedVersion: NEW, installedVersion: NEW, canRefresh: true };
    await signerRoute.refreshInstall();
    render(<ExtensionOutdatedBanner />);
    const banner = screen.getByTestId('extension-outdated');
    expect(banner).toHaveTextContent(`The extension folder now holds build ${NEW}.`);
    expect(within(banner).getByText(ADDRESS)).toBeInTheDocument();
    expect(banner).toHaveTextContent('then click Reload on the Machine signer card');
  });
});
