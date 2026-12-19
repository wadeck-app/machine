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
