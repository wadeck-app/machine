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
    expect(screen.getAllByText(/chrome:\/\/extensions/).length).toBeGreaterThan(0);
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
  it('extension present and not paired: Pair on the line proposes the pinned admin key (GET /admin-identity), then the badge says Paired', async () => {
    const fake = await createFakeExtensionPort();
    fake.behavior.paired = false;
    signerRoute.setPort(fake);
    const asked: string[] = [];
    Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, {
      elevate: async () => {},
      fetcher: async (url: string) => {
        asked.push(url);
        if (url === 'GET /api/modules/machine/admin-key') {
          return { file: fake.keyFile };
        }
        if (url === 'GET /api/modules/machine/admin-identity') {
          return { adminKeyId: fake.keyId, adminPublicKey: fake.publicKey };
        }
        throw new Error(`unexpected ${url}`);
      },
    });
    draw();
    const status = await screen.findByTestId('extension-status');
    await waitFor(() => expect(status).toHaveTextContent('Installed, not paired'));
    // The next action is on the page, not only in a tooltip: what to press, where to confirm, what the line reads once done.
    expect(status).toHaveTextContent('Press Pair, then confirm in the extension window. Once paired, this line reads "Signer extension: Paired".');
    await userEvent.click(screen.getByRole('button', { name: 'Pair' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Pair' })).toBeNull());
    expect(status).not.toHaveTextContent('not paired');
    expect(status).not.toHaveTextContent('Once paired');
    expect(fake.received.filter((m) => (m as { type: string }).type === 'pair')).toEqual([{ v: 1, type: 'pair', adminKeyId: fake.keyId, adminPublicKey: fake.publicKey, keyFile: fake.keyFile }]);
    expect(asked.filter((u) => !u.endsWith('/extension-install'))).toEqual(['GET /api/modules/machine/admin-identity', 'GET /api/modules/machine/admin-key']);
  });

  // MACH-242: a machine in policy mode local refuses the Allow context ("manages its own allow list ... nothing was signed"): pairing has nothing to do with it and must not ask it.
  it('pairing on a machine in policy mode local works and never asks the Allow context nor says anything about an allow list', async () => {
    const fake = await createFakeExtensionPort();
    fake.behavior.paired = false;
    signerRoute.setPort(fake);
    const asked: string[] = [];
    Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, {
      elevate: async () => {},
      fetcher: async (url: string) => {
        asked.push(url);
        if (url.includes('/allow/')) {
          throw new Error('"desk" manages its own allow list (policy mode local): an admin signature would be refused there. Nothing was signed');
        }
        if (url === 'GET /api/modules/machine/machines') {
          return { machines: [{ uuid: 'self-1', name: 'desk', self: true }] };
        }
        if (url === 'GET /api/modules/machine/admin-identity') {
          return { adminKeyId: fake.keyId, adminPublicKey: fake.publicKey };
        }
        if (url === 'GET /api/modules/machine/admin-key') {
          return { file: fake.keyFile };
        }
        throw new Error(`unexpected ${url}`);
      },
    });
    draw();
    const status = await screen.findByTestId('extension-status');
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Pair' })).toBeNull());
    expect(status.textContent).not.toMatch(/allow list|nothing was signed|manages its own/i);
    expect(asked.some((u) => u.includes('/allow/'))).toBe(false);
    expect(fake.received.filter((m) => (m as { type: string }).type === 'pair')).toHaveLength(1);
  });

  it('the key file cannot be read: the line says so, no pair message is sent, the button stays', async () => {
    const fake = await createFakeExtensionPort();
    fake.behavior.paired = false;
    signerRoute.setPort(fake);
    Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, {
      elevate: async () => {},
      fetcher: async (url: string) => {
        if (url === 'GET /api/modules/machine/admin-identity') {
          return { adminKeyId: fake.keyId, adminPublicKey: fake.publicKey };
        }
        throw new Error('this machine holds no admin key file');
      },
    });
    draw();
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }));
    expect(await screen.findByText(/no admin key file/)).toBeInTheDocument();
    expect(fake.received.filter((m) => (m as { type: string }).type === 'pair')).toEqual([]);
    expect(screen.getByRole('button', { name: 'Pair' })).toBeInTheDocument();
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

    it('repoRoot unknown: a visible warning with the fix, NO relative build command on the page', async () => {
      shellAnswers({ outFolder: 'C:/cfg/signer-extension' });
      await open();
      expect(await screen.findByText(/Build command unavailable: the machine repository was not found next to the module/)).toBeInTheDocument();
      expect(screen.queryByText(/build\.mjs/)).toBeNull();
      expect(screen.getByText('C:/cfg/signer-extension')).toBeInTheDocument();
    });

    it('numbered steps on the page: chrome://extensions as a copy block (not a link) with the why, what to see, and the Paired outcome', async () => {
      shellAnswers({ outFolder: 'C:/cfg/signer-extension', repoRoot: 'C:/src/machine' });
      await open();
      expect(await screen.findByText(/^3\. Open chrome:\/\/extensions in a new tab: browsers do not let a web page open it/)).toBeInTheDocument();
      expect(screen.getByText('chrome://extensions')).toBeInTheDocument();
      expect(screen.queryByRole('link')).toBeNull();
      expect(screen.getByText('5. Click Load unpacked and select this folder:')).toBeInTheDocument();
      expect(screen.getByText(/A Machine signer card appears with the id/)).toBeInTheDocument();
      expect(screen.getByText(/Once done the line reads Signer extension: Paired/)).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Copy' }).length).toBeGreaterThanOrEqual(4);
    });

    it('the module does not answer: a visible warning names the cause and the fix, no invented folder', async () => {
      await open();
      expect(await screen.findByText(/Install folder unknown: the machine module did not say where to install \(the app-core shell does not provide appFetcher\(\)/)).toBeInTheDocument();
      expect(screen.getByText(/check that the module is running and up to date/)).toBeInTheDocument();
      expect(screen.queryByText(/signer-extension"/)).toBeNull();
    });
  });
});

// The version check: the extension reports its CalVer, the machine module says which one this page expects (GET /extension-install `expectedVersion`).
describe('ExtensionStatus version check', () => {
  const EXPECTED = '2026.12.19-415-06297457';
  const OLD = '2026.12.18-400-aaaaaaaa';
  const install = { outFolder: 'C:/cfg/signer-extension', repoRoot: 'C:/src/machine', expectedVersion: EXPECTED, canRefresh: true };
  // The badge tooltip is the dsl-ui one (no native title): hover the badge and read the tooltip.
  const tooltipOf = async (label: string): Promise<string> => {
    await userEvent.hover(screen.getByText(label));
    await screen.findAllByRole('tooltip');
    // The icon-only info button of the banner has its own tooltip: only the badge one is read here.
    return screen.getAllByRole('tooltip').map((e) => e.textContent ?? '').filter((x) => x !== 'Show the steps and the paths').join(' | ');
  };
  const withExtension = async (extVersion: string | undefined, answer: unknown = install, paired = true, ...rest: [protocols?: number[] | undefined]) => {
    const fake = await createFakeExtensionPort({ behavior: { extVersion, paired, ...(rest.length > 0 ? { protocols: rest[0] } : {}) } });
    signerRoute.setPort(fake);
    shellAnswers(answer);
    draw();
    return screen.findByTestId('extension-status');
  };

  it('same version: just Paired, the version only in the tooltip, no Update', async () => {
    const status = await withExtension(EXPECTED);
    await waitFor(() => expect(status).toHaveTextContent('Paired'));
    expect(await tooltipOf('Paired')).toBe(`Extension ${EXPECTED}`);
    expect(status).not.toHaveTextContent('Outdated');
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
  });

  it('older version: badge Outdated (warning) with both versions in the tooltip, and an Update fold with the steps (no terminal)', async () => {
    const status = await withExtension(OLD);
    await waitFor(() => expect(status).toHaveTextContent('Outdated'));
    // The one banner is on screen at once: ONE short line, Update, the steps folded.
    const banner = await screen.findByTestId('extension-outdated');
    expect(banner).toHaveTextContent('Signer extension out of date');
    expect(screen.getByRole('button', { name: 'Update the extension' })).toBeInTheDocument();
    expect(screen.queryByText('C:/cfg/signer-extension')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show the steps and the paths' }));
    expect(banner).toHaveTextContent(`build ${OLD}, this page needs ${EXPECTED}`);
    expect(screen.getByText('C:/cfg/signer-extension')).toBeInTheDocument();
    expect(screen.getByText(/Click Reload on the Machine signer card/)).toBeInTheDocument();
    expect(screen.queryByText(/build\.mjs/)).toBeNull();
    // The install steps (Load unpacked, extension id) are not repeated: the folder is already loaded.
    expect(screen.queryByText(/Load unpacked/)).toBeNull();
    // Read last: an open tooltip stays in the page and would repeat the sentence above.
    const tip = await tooltipOf('Outdated');
    expect(tip).toContain(OLD);
    expect(tip).toContain(EXPECTED);
  });

  it('newer version: says so in the tooltip, no alarm', async () => {
    const status = await withExtension('2026.12.20-1-aaaaaaaa');
    await waitFor(() => expect(status).toHaveTextContent('Paired'));
    expect(await tooltipOf('Paired')).toMatch(/newer than/);
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
  });

  it('a build that reports no version: Outdated with that reason', async () => {
    const status = await withExtension(undefined);
    await waitFor(() => expect(status).toHaveTextContent('Outdated'));
    await userEvent.click(await screen.findByRole('button', { name: 'Show the steps and the paths' }));
    expect(screen.getByTestId('extension-outdated')).toHaveTextContent('Your extension is build not reported');
    expect(await tooltipOf('Outdated')).toContain('does not report its version');
  });

  it('the module cannot say which version is expected: Paired, no alarm, the reason in the tooltip', async () => {
    const status = await withExtension(EXPECTED, { outFolder: 'C:/cfg/signer-extension', versionProblem: 'the repository was not found from C:/x' });
    await waitFor(() => expect(status).toHaveTextContent('Paired'));
    expect(await tooltipOf('Paired')).toContain('the repository was not found from C:/x');
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
  });

  it('not paired and outdated: the hint comes before Pair, and Pair still works (no blocking)', async () => {
    const status = await withExtension(OLD, install, false);
    const pair = await screen.findByRole('button', { name: 'Pair' });
    await waitFor(() => expect(status).toHaveTextContent('Outdated'));
    const hint = screen.getByText('Outdated extension: update it first, then pair.');
    expect(hint.compareDocumentPosition(pair) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pair).toBeEnabled();
  });

  it('Check again asks the module again (the page may have been opened before the sources changed)', async () => {
    const asked = shellAnswers(install);
    signerRoute.setPort(await createFakeExtensionPort({ behavior: { extVersion: OLD } }));
    draw();
    await waitFor(() => expect(asked).toHaveLength(1));
    await userEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(asked).toHaveLength(2));
  });

  it('outdated: the banner is visible without any click and has no folding Update toggle on the status line', async () => {
    await withExtension(OLD);
    expect(await screen.findByTestId('extension-outdated')).toHaveTextContent('Signer extension out of date');
    expect(screen.getAllByRole('button', { name: /^Update/ })).toHaveLength(1);
  });

  it('same version but no sign-many (protocol 2) reported: Outdated, the banner names the missing capability', async () => {
    const status = await withExtension(EXPECTED, install, true, [1]);
    await waitFor(() => expect(status).toHaveTextContent('Outdated'));
    await userEvent.click(screen.getByRole('button', { name: 'Show the steps and the paths' }));
    expect(screen.getByTestId('extension-outdated')).toHaveTextContent(/cannot sign several documents/);
  });

  it('even when the module cannot say the expected version, a build without sign-many is Outdated', async () => {
    const status = await withExtension(EXPECTED, { outFolder: 'C:/cfg/signer-extension', versionProblem: 'the repository was not found' }, true, undefined);
    await waitFor(() => expect(status).toHaveTextContent('Outdated'));
    await userEvent.click(screen.getByRole('button', { name: 'Show the steps and the paths' }));
    expect(screen.getByTestId('extension-outdated')).toHaveTextContent(/cannot sign several documents/);
  });

  it('up to date: no warning', async () => {
    const status = await withExtension(EXPECTED);
    await waitFor(() => expect(status).toHaveTextContent('Paired'));
    expect(screen.queryByTestId('extension-outdated')).toBeNull();
  });
});
