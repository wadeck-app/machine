import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import register from './index.js';
import { makeTempDir, removeTempDir } from './tempDir.testUtil.js';
import { extensionInstall } from './extensionInstall.js';
import { registerExtensionInstallRoute } from './extensionInstallRoute.js';

// GET /extension-install is registered by the module and answers with the folder under the config dir.

type Handler = (req: unknown, reply: Reply) => unknown;
interface Reply { code(status: number): Reply; send(body: unknown): unknown }

let configDir: string;
let previous: string | undefined;
beforeEach(() => {
  configDir = makeTempDir('app-module-machine-extroute-');
  previous = process.env['MACHINE_CONFIG_DIR'];
  process.env['MACHINE_CONFIG_DIR'] = configDir;
});
afterEach(() => {
  if (previous === undefined) delete process.env['MACHINE_CONFIG_DIR'];
  else process.env['MACHINE_CONFIG_DIR'] = previous;
  removeTempDir(configDir);
});

describe('GET /extension-install', () => {
  it('answers 200 with the outFolder of the config dir', async () => {
    const map = new Map<string, Handler>();
    register({ registerRoute: (method: string, path: string, handler: Handler) => { map.set(`${method} ${path}`, handler); } } as never);
    const handler = map.get('GET /extension-install');
    if (handler === undefined) throw new Error('route not registered: GET /extension-install');
    let status = 0;
    let body: unknown;
    const reply: Reply = { code: (s) => { status = s; return reply; }, send: (b) => { body = b; return b; } };
    await handler({}, reply);
    expect(status).toBe(200);
    expect((body as { outFolder: string }).outFolder).toBe(extensionInstall(configDir, process.cwd()).outFolder);
    // The version the page expects comes with it (computed from the sources of the repository the tests run in).
    expect((body as { expectedVersion?: string }).expectedVersion).toMatch(/^\d{4}\.\d{2}\.\d{2}-\d+-[0-9a-f]{8}$/);
  });

  it('answers 200 with a versionProblem (never a made-up version) when the repository is not found', async () => {
    const answers: unknown[] = [];
    const handlers = new Map<string, Handler>();
    registerExtensionInstallRoute({ registerRoute: (m: string, p: string, h: Handler) => { handlers.set(`${m} ${p}`, h); } }, () => configDir, () => configDir);
    const reply: Reply = { code: () => reply, send: (b) => { answers.push(b); return b; } };
    await handlers.get('GET /extension-install')?.({}, reply);
    expect(answers[0]).toMatchObject({ outFolder: expect.any(String), versionProblem: expect.stringContaining('repository') });
    expect(answers[0]).not.toHaveProperty('expectedVersion');
  });
});

// The page updates the extension folder itself: GET says whether it can and what the folder holds, POST does it.
describe('the refresh of the extension folder', () => {
  const embedded = { version: '2026.12.24-80-bbbbbbbb', manifest: { version_name: '2026.12.24-80-bbbbbbbb', externally_connectable: { matches: ['http://placeholder.invalid/*'] } }, files: { 'sw.js': Buffer.from('//').toString('base64') } };
  const setup = (deps: Parameters<typeof registerExtensionInstallRoute>[3]) => {
    const handlers = new Map<string, Handler>();
    const options = new Map<string, unknown>();
    registerExtensionInstallRoute({ registerRoute: (m: string, p: string, h: Handler, o?: unknown) => { handlers.set(`${m} ${p}`, h); options.set(`${m} ${p}`, o); } }, () => configDir, () => configDir, deps);
    const call = async (key: string, req: unknown) => {
      let status = 0;
      let body: unknown;
      const reply: Reply = { code: (s) => { status = s; return reply; }, send: (b) => { body = b; return b; } };
      await handlers.get(key)?.(req, reply);
      return { status, body: body as Record<string, unknown> };
    };
    return { call, options };
  };

  it('GET with a prebuilt extension and no repository: it can refresh, and the expected build is the prebuilt one (no versionProblem)', async () => {
    const { body } = await setup({ embedded }).call('GET /extension-install', {});
    expect(body).toMatchObject({ canRefresh: true, expectedVersion: '2026.12.24-80-bbbbbbbb' });
    expect(body).not.toHaveProperty('versionProblem');
  });

  it('GET with nothing to rebuild from: cannot refresh, with the cause and the fix', async () => {
    const { body } = await setup({}).call('GET /extension-install', {});
    expect(body).toMatchObject({ canRefresh: false, refreshProblem: expect.stringContaining('machine cli update') });
  });

  it('POST /extension-refresh is a write route that needs the module header, then writes the folder for the page origin', async () => {
    const { call, options } = setup({ embedded });
    expect(options.get('POST /extension-refresh')).toEqual({ effect: 'write' });
    const refused = await call('POST /extension-refresh', { headers: {}, body: { origin: 'http://127.0.0.1:4860' } });
    expect(refused.status).toBe(403);
    const done = await call('POST /extension-refresh', { headers: { 'x-machine-module': '1' }, body: { origin: 'http://127.0.0.1:4860' } });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ ok: true, version: '2026.12.24-80-bbbbbbbb', source: 'prebuilt' });
    const again = await call('GET /extension-install', {});
    expect(again.body).toMatchObject({ installedVersion: '2026.12.24-80-bbbbbbbb' });
  });

  it('POST says what is wrong with the body and what cannot be built, as errors with cause and fix', async () => {
    const withRepoless = setup({});
    const noBuild = await withRepoless.call('POST /extension-refresh', { headers: { 'x-machine-module': '1' }, body: { origin: 'http://127.0.0.1:4860' } });
    expect(noBuild.status).toBe(409);
    expect(noBuild.body).toMatchObject({ kind: 'no_extension_build', error: expect.stringContaining('machine cli update') });
    const bad = await setup({ embedded }).call('POST /extension-refresh', { headers: { 'x-machine-module': '1' }, body: {} });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ kind: 'bad_origin' });
  });
});

// GET /extension-open: the "Open chrome://extensions" link of the page (a real <a>: ctrl+click, middle click, new tab). It launches Chrome on THIS machine only, and only for a request
// the browser says comes from this very origin (or from the address bar): Sec-Fetch-Site same-origin or none. The address is computed here, never taken from the request.
describe('GET /extension-open', () => {
  const setup = (openChrome: (id: string) => Promise<{ launcher: string; url: string }>) => {
    const handlers = new Map<string, Handler>();
    const options = new Map<string, unknown>();
    registerExtensionInstallRoute({ registerRoute: (m: string, p: string, h: Handler, o?: unknown) => { handlers.set(`${m} ${p}`, h); options.set(`${m} ${p}`, o); } }, () => configDir, () => configDir, { openChrome });
    const call = async (req: unknown) => {
      let status = 0;
      let body: unknown;
      const reply = { code: (s: number) => { status = s; return reply; }, send: (b: unknown) => { body = b; return b; } };
      const handler = handlers.get('GET /extension-open');
      if (handler === undefined) throw new Error('route not registered: GET /extension-open');
      await handler(req, reply);
      return { status, body: String(body) };
    };
    return { call, handlers, options };
  };
  const from = (site: string | undefined, query: unknown = {}) => ({ headers: site === undefined ? {} : { 'sec-fetch-site': site }, query });

  it('is registered as a GET (a link), not a POST', () => {
    const { handlers, options } = setup(async () => ({ launcher: 'x', url: 'x' }));
    expect(handlers.has('POST /extension-open')).toBe(false);
    expect(options.get('GET /extension-open')).toEqual({ effect: 'write' });
  });

  it.each(['same-origin', 'none'])('Sec-Fetch-Site %s: Chrome is launched on the fixed extension id and the page is ONE plain-text line', async (site) => {
    const asked: string[] = [];
    const { call } = setup(async (id) => { asked.push(id); return { launcher: 'chrome.exe', url: `chrome://extensions/?id=${id}` }; });
    const r = await call(from(site));
    expect(r.status).toBe(200);
    expect(r.body).toContain('Chrome was asked to open the extensions page. You can close this tab.');
    expect(asked).toEqual(['dcodjiccoebengafnfgccpcaliaclaok']);
  });

  it.each(['cross-site', 'same-site', 'bogus', ''])('Sec-Fetch-Site %j: refused, nothing launched, the page says why', async (site) => {
    const asked: string[] = [];
    const { call } = setup(async (id) => { asked.push(id); return { launcher: 'x', url: 'x' }; });
    const r = await call(from(site));
    expect(r.status).toBe(403);
    expect(r.body).toContain('Sec-Fetch-Site');
    expect(r.body).toContain('chrome://extensions');
    expect(asked).toEqual([]);
  });

  it('a request without the header is refused the same way, nothing launched', async () => {
    const asked: string[] = [];
    const { call } = setup(async (id) => { asked.push(id); return { launcher: 'x', url: 'x' }; });
    expect((await call(from(undefined))).status).toBe(403);
    expect(asked).toEqual([]);
  });

  it('the id of the request is ignored: the launched address is only the fixed one', async () => {
    const asked: string[] = [];
    const { call } = setup(async (id) => { asked.push(id); return { launcher: 'x', url: 'x' }; });
    await call(from('same-origin', { id: 'evilevilevilevilevilevilevilevil', url: 'https://evil.example' }));
    expect(asked).toEqual(['dcodjiccoebengafnfgccpcaliaclaok']);
  });

  it('a launch that fails shows the reason and the exact steps in the page, with the address to copy', async () => {
    const { OpenChromeError } = await import('./openChrome.js');
    const { call } = setup(async () => { throw new OpenChromeError(404, 'chrome_not_found', 'no chrome.exe at <X>; open it yourself: copy chrome://extensions/?id=a and paste it in the address bar of Chrome'); });
    const r = await call(from('same-origin'));
    expect(r.status).toBe(404);
    expect(r.body).toContain('no chrome.exe at <X>');
    expect(r.body).toContain('chrome://extensions/?id=dcodjiccoebengafnfgccpcaliaclaok');
    expect(r.body).toMatch(/Reload/);
  });
});
