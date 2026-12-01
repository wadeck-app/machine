import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeOrchStub, type OrchStub } from './orchStub.js';
import { enableStartup, startupStatus } from './startup.js';

// Release 1 of decision 126: no staged launcher, so no node_modules junction next to it (bundleLink.ts is deleted with the launcher code in release 2).
// Stub orch, temp folders only: the real orch job and the real configuration folder are never touched.

let root: string;
let configDir: string;
let stub: OrchStub;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-nobundlelink-'));
  configDir = join(root, 'config');
  mkdirSync(configDir);
  stub = makeOrchStub();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(stub.dir, { recursive: true, force: true });
});

const ctx = () => ({
  configDir,
  orch: stub.orch,
  start: false,
  platform: 'win32' as const,
  execPath: 'C:\\Program Files\\nodejs\\node.exe',
  bundlePath: 'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@wadeck-app\\machine-cli\\machine.cjs',
});

describe('no node_modules junction', () => {
  it('enable and status on a global install under node_modules create nothing in the configuration folder', async () => {
    stub.script({ ensure: { stdout: 'added machine\n' }, show: { code: 3 }, list: { stdout: '[]' } });
    const r = await enableStartup(ctx());
    expect(r).not.toHaveProperty('bundleLink');
    expect(r.command).not.toMatch(/wscript|LAUNCHER_BUNDLE_OVERRIDE|machine-daemon\.vbs/);
    expect(await startupStatus(ctx())).not.toHaveProperty('bundleLink');
    expect(existsSync(join(configDir, 'bin'))).toBe(false);
  });
});
