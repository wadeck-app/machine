import { describe, expect, it } from 'vitest';
import { extensionInstallRoutes } from './extensionRefreshMock.js';

// The extension routes of a dev scenario: the real ones would rewrite the extension folder of the person's machine, so a scenario answers its own state.

const GET = 'GET /api/modules/machine/extension-install';
const POST = 'POST /api/modules/machine/extension-refresh';
const req = (body: unknown = {}) => ({ params: {}, body });

describe('extensionInstallRoutes', () => {
  it('GET says the folder, the build it holds, the build needed and that the page can refresh', () => {
    const routes = extensionInstallRoutes({ installed: 'A', expected: 'B', canRefresh: true });
    expect(routes[GET]?.(req()).body).toMatchObject({ outFolder: expect.stringContaining('signer-extension'), installedVersion: 'A', expectedVersion: 'B', canRefresh: true });
  });

  it('POST refuses a body with no origin, then writes nothing and the folder holds the needed build afterwards', () => {
    const routes = extensionInstallRoutes({ installed: 'A', expected: 'B', canRefresh: true });
    expect(routes[POST]?.(req({})).status).toBe(400);
    expect(routes[GET]?.(req()).body).toMatchObject({ installedVersion: 'A' });
    const done = routes[POST]?.(req({ origin: 'http://127.0.0.1:4860' }));
    expect(done?.body).toMatchObject({ ok: true, version: 'B', previousVersion: 'A', source: 'prebuilt' });
    expect(routes[GET]?.(req()).body).toMatchObject({ installedVersion: 'B' });
  });

  it('a module that cannot refresh says why and refuses the button', () => {
    const routes = extensionInstallRoutes({ installed: 'A', expected: 'B', canRefresh: false });
    expect(routes[GET]?.(req()).body).toMatchObject({ canRefresh: false, refreshProblem: expect.stringContaining('machine cli update') });
    expect(routes[POST]?.(req({ origin: 'http://127.0.0.1:4860' })).status).toBe(409);
  });

  it('GET /extension-open answers a one-line page and opens nothing (a scenario never starts the browser of the person); no POST', () => {
    const routes = extensionInstallRoutes({ installed: 'A', expected: 'B', canRefresh: true });
    expect(routes['GET /api/modules/machine/extension-open']?.(req())).toMatchObject({ status: 200, body: expect.stringContaining('Chrome was NOT started') });
    expect(routes['POST /api/modules/machine/extension-open']).toBeUndefined();
  });
});
