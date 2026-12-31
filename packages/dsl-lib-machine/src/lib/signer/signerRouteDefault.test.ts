// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeExtensionPort } from './fakePort.js';
import { SETTING_KEY, signerRoute } from './signerRoute.js';

// MACH-338: with the extension installed and paired, "Sign with the extension" is ON by default; an explicit switch-off is remembered.

beforeEach(() => signerRoute.reset());
afterEach(() => signerRoute.reset());

describe('the default of "Sign with the extension"', () => {
  it('installed and paired: ON, and nothing is stored', async () => {
    signerRoute.setPort(await createFakeExtensionPort());
    await signerRoute.check();
    expect(signerRoute.enabled()).toBe(true);
    expect(signerRoute.snapshot().enabled).toBe(true);
    expect(window.localStorage.getItem(SETTING_KEY)).toBeNull();
  });

  it('before the extension answered it is ON (never the passphrase field by surprise)', async () => {
    signerRoute.setPort(await createFakeExtensionPort());
    expect(signerRoute.enabled()).toBe(true);
  });

  it('no extension in the browser: OFF, at once', async () => {
    expect(signerRoute.enabled()).toBe(false);
    await signerRoute.check();
    expect(signerRoute.enabled()).toBe(false);
  });

  it('installed but not paired: OFF', async () => {
    signerRoute.setPort(await createFakeExtensionPort({ behavior: { paired: false } }));
    await signerRoute.check();
    expect(signerRoute.enabled()).toBe(false);
  });

  it('switched off by the person: stays OFF, also on the next page', async () => {
    signerRoute.setPort(await createFakeExtensionPort());
    await signerRoute.check();
    signerRoute.setEnabled(false);
    await signerRoute.check();
    expect(signerRoute.enabled()).toBe(false);
    expect(window.localStorage.getItem(SETTING_KEY)).toBe('0');
  });
});
