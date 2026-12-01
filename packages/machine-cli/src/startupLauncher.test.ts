import * as realFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli } from './testing.js';
import { makeOrchStub, type OrchStub } from './orchStub.js';
import { platformPackageName } from './platformBinary.js';
import { enableStartup, launcherBundleOverride, registeredForm, startupStatus, StartupError, type DaemonSource, type StartupContext } from './startup.js';

// The staged launcher form of the orch job (spec: packaging.md sections 3.4 and 8). The orch is the stub, never the real one.

let root: string;
let configDir: string;
let stub: OrchStub;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-startup-launcher-'));
  configDir = join(root, 'config');
  mkdirSync(configDir);
  stub = makeOrchStub();
});
afterEach(() => {
  delete process.env.ORCH_STUB_WATCH;
  rmSync(root, { recursive: true, force: true });
  rmSync(stub.dir, { recursive: true, force: true });
});

const NODE = '/home/u/.nvm/versions/node/v24.22.2/bin/node';
const NODE_PATH_PART = `PATH='/home/u/.nvm/versions/node/v24.22.2/bin':"\${PATH:-/usr/local/bin:/usr/bin:/bin}"`;
const UNIX_BUNDLE: DaemonSource = { platform: 'linux', execPath: '/usr/bin/node', scriptPath: '/opt/m/machine.cjs' };
const ensureArgs = (command: string) => ['ensure', 'startup', 'machine', '--command', command, '--restart-on-exit', '--timeout', '0', '--restart-if-changed', '--liveness-strategy', 'portFile', '--liveness-port-file', join(configDir, 'daemon.port.json'), '--json'];

describe('launcherBundleOverride (port of the rule of orch launcher-bundle.ts)', () => {
  const spec = '@wadeck-app/machine-cli/machine.cjs';
  const same = (p: string) => p;

  it('no node on PATH: the launcher cannot find anything by itself, the bundle is the override', () => {
    expect(launcherBundleOverride({ bundle: '/b/machine.cjs', spec, nodeDir: null, realpath: same })).toBe('/b/machine.cjs');
  });

  it('the bundle is the one the launcher finds under <node dir>/node_modules/<spec>: no override', () => {
    const bundle = join('/n', 'node_modules', '@wadeck-app', 'machine-cli', 'machine.cjs');
    expect(launcherBundleOverride({ bundle, spec, nodeDir: '/n', realpath: same })).toBeUndefined();
  });

  it('a junction (nvm) that resolves to the same real file counts as the same bundle', () => {
    const real = (p: string) => (p.includes('node_modules') ? '/real/machine.cjs' : p);
    expect(launcherBundleOverride({ bundle: '/real/machine.cjs', spec, nodeDir: '/n', realpath: real })).toBeUndefined();
  });

  it('any other bundle (checkout, a unix prefix with lib/) stays fixed by an override; a lookup that fails counts as not found', () => {
    expect(launcherBundleOverride({ bundle: '/elsewhere/machine.cjs', spec, nodeDir: '/n', realpath: same })).toBe('/elsewhere/machine.cjs');
    const throwing = () => {
      throw new Error('ENOENT');
    };
    expect(launcherBundleOverride({ bundle: '/b/machine.cjs', spec, nodeDir: '/n', realpath: throwing })).toBe('/b/machine.cjs');
  });
});

describe('registeredForm (which form a stored command is)', () => {
  it('recognises the staged launcher on both platforms, with or without the override and the config dir', () => {
    expect(registeredForm('"C:\\cfg\\bin\\1\\machine.exe" daemon')).toBe('legacy-launcher');
    expect(registeredForm("LAUNCHER_BUNDLE_OVERRIDE='/b/machine.cjs' '/cfg/bin/1/machine' daemon --config-dir '/c'")).toBe('legacy-launcher');
    expect(registeredForm(`LAUNCHER_BUNDLE_OVERRIDE='/b/machine.cjs' PATH='/n/bin':"\${PATH:-/usr/local/bin:/usr/bin:/bin}" '/cfg/bin/1/machine' daemon`)).toBe('legacy-launcher');
    expect(registeredForm(`PATH='/n/bin':"\${PATH:-/usr/local/bin:/usr/bin:/bin}" '/cfg/bin/1/machine' daemon`)).toBe('legacy-launcher');
  });

  it('recognises the node + bundle form', () => {
    expect(registeredForm('"C:\\Program Files\\nodejs\\node.exe" "C:\\x\\machine.cjs" daemon')).toBe('node');
    expect(registeredForm("'/usr/bin/node' '/opt/it'\\''s here/machine.cjs' daemon")).toBe('node');
  });

  it('anything else is unknown, not guessed', () => {
    expect(registeredForm('echo hi')).toBe('unknown');
  });
});

