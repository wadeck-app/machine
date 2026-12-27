import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_CORE_SHELL_GLOBAL } from '../shellApi.js';
import { signerRoute } from './signerRoute.js';

// The page asks the machine module to refresh the extension folder itself (no terminal for the person): what it sends, what it keeps, and every failure said with its fix.

const calls: Array<{ url: string; body?: unknown; headers?: Record<string, string> | undefined }> = [];
let answers: Record<string, unknown>;

beforeEach(() => {
  calls.length = 0;
  answers = {};
  signerRoute.reset();
  Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, {
    elevate: async () => undefined,
    fetcher: async (url: string, _p?: Record<string, string>, body?: unknown, headers?: Record<string, string>) => {
      calls.push({ url, body, headers });
      const a = answers[url];
      if (a instanceof Error) {
        throw a;
      }
      return a;
    },
  });
});
afterEach(() => {
  signerRoute.reset();
  Reflect.deleteProperty(globalThis, APP_CORE_SHELL_GLOBAL);
});

describe('loadInstall: what the module says about refreshing', () => {
  it('keeps the installed build, whether the module can refresh, and why not', async () => {
    answers['GET /api/modules/machine/extension-install'] = { outFolder: 'C:\\c\\signer-extension', expectedVersion: '2026.12.24-80-bbbbbbbb', installedVersion: '2026.12.22-66-aaaaaaaa', canRefresh: true };
    await signerRoute.loadInstall();
    expect(signerRoute.snapshot()).toMatchObject({ extensionFolder: 'C:\\c\\signer-extension', expectedVersion: '2026.12.24-80-bbbbbbbb', installedVersion: '2026.12.22-66-aaaaaaaa', canRefresh: true });
  });

  it('a module that does not know the field is an older module: canRefresh stays false with its reason, never silently true', async () => {
    answers['GET /api/modules/machine/extension-install'] = { outFolder: 'C:\\c\\signer-extension' };
    await signerRoute.loadInstall();
    const s = signerRoute.snapshot();
    expect(s.canRefresh).toBe(false);
    expect(s.refreshProblem).toMatch(/older|update/i);
  });

  it('the reason the module gives is kept', async () => {
    answers['GET /api/modules/machine/extension-install'] = { outFolder: 'C:\\c\\signer-extension', canRefresh: false, refreshProblem: 'no prebuilt extension: reinstall machine' };
    await signerRoute.loadInstall();
    expect(signerRoute.snapshot()).toMatchObject({ canRefresh: false, refreshProblem: 'no prebuilt extension: reinstall machine' });
  });
});

describe('refreshExtension', () => {
  it('posts this page origin with the module header, then keeps the build the folder now holds', async () => {
    answers['POST /api/modules/machine/extension-refresh'] = { ok: true, folder: 'C:\\c\\signer-extension', version: '2026.12.24-80-bbbbbbbb', previousVersion: '2026.12.22-66-aaaaaaaa' };
    await signerRoute.refreshExtension();
    expect(calls[0]).toMatchObject({ url: 'POST /api/modules/machine/extension-refresh', body: { origin: window.location.origin }, headers: { 'x-machine-module': '1' } });
    expect(signerRoute.snapshot()).toMatchObject({ refreshedTo: '2026.12.24-80-bbbbbbbb', refreshing: false });
    expect(signerRoute.snapshot().refreshError).toBeUndefined();
  });

  it('a failure is kept with the words of the module, and nothing is claimed refreshed', async () => {
    answers['POST /api/modules/machine/extension-refresh'] = new Error('this install ships no prebuilt extension: update machine');
    await signerRoute.refreshExtension();
    expect(signerRoute.snapshot().refreshedTo).toBeUndefined();
    expect(signerRoute.snapshot().refreshing).toBe(false);
    expect(signerRoute.snapshot().refreshError).toMatch(/ships no prebuilt extension/);
  });

  it('an answer that does not name the build is refused, not trusted', async () => {
    answers['POST /api/modules/machine/extension-refresh'] = { ok: true };
    await signerRoute.refreshExtension();
    expect(signerRoute.snapshot().refreshedTo).toBeUndefined();
    expect(signerRoute.snapshot().refreshError).toMatch(/did not say which build/);
  });
});

describe('refused domains', () => {
  it('an unknown-domain answer is remembered until the next check', async () => {
    signerRoute.reportRefusedDomain('machine/policy-read/v1');
    expect(signerRoute.snapshot().refusedDomains).toEqual(['machine/policy-read/v1']);
    signerRoute.setPort({ send: async () => ({}), detect: async () => ({ state: 'present', code: 'ok', reason: 'x' }) });
    await signerRoute.check();
    expect(signerRoute.snapshot().refusedDomains).toEqual([]);
  });
});

