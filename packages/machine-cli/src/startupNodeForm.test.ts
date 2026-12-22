import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as realFs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli } from './testing.js';
import { makeOrchStub, type OrchStub } from './orchStub.js';
import { daemonCommand, disableStartup, enableStartup, isMachineJob, quoteArg, registeredForm, startupStatus, StartupError, type DaemonSource, type StartupContext } from './startup.js';

// Release 1 of the removal of the Go launchers (plan 2026-12-01_remove-go-launchers.md): `enable` registers `"<node>" "<bundle>" daemon` on every platform,
// a job registered by an older release (launcher, wscript wrapper) is recognised as legacy and migrated. The orch is the stub, never the real one.

let root: string;
let configDir: string;
let stub: OrchStub;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-nodeform-'));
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
const BUNDLE = '/opt/lib/machine.cjs';
const portFile = () => join(configDir, 'daemon.port.json');
const unixCtx = (extra: Partial<StartupContext> = {}): StartupContext => ({ configDir, orch: stub.orch, start: false, platform: 'linux', env: { PATH: '' }, bundlePath: BUNDLE, execPath: NODE, ...extra });
const NODE_DIR = '/home/u/.nvm/versions/node/v24.22.2/bin';
// Unix: the directory of node is put in front of the PATH of the job (children such as orch or npm start with `#!/usr/bin/env node`, review M1).
const PATH_PART = `PATH='${NODE_DIR}':"\${PATH:-/usr/local/bin:/usr/bin:/bin}"`;
const nodeCommand = () => `${PATH_PART} '${NODE}' '${BUNDLE}' daemon --config-dir '${configDir}'`;
const LEGACY_UNIX = `LAUNCHER_BUNDLE_OVERRIDE='${BUNDLE}' PATH='/n/bin':"\${PATH:-/usr/local/bin:/usr/bin:/bin}" '/cfg/bin/1/machine' daemon`;
const LEGACY_WIN = '"C:\\cfg\\bin\\1\\machine.exe" daemon';
const LEGACY_WRAPPER = '"C:\\Windows\\System32\\wscript.exe" //B //Nologo "C:\\cfg\\bin\\1\\machine-daemon.vbs" 0123456789ab';
const shown = (command: string) => ({ show: { stdout: JSON.stringify({ command, liveness: { strategy: 'portFile', portFile: portFile() } }) }, list: { stdout: '[]' } });

describe('registeredForm', () => {
  it('names the node form `node` and the forms of the old releases `legacy-launcher` and `legacy-launcher-wrapper`', () => {
    expect(registeredForm('"C:\\Program Files\\nodejs\\node.exe" "C:\\x\\machine.cjs" daemon')).toBe('node');
    expect(registeredForm("'/usr/bin/node' '/opt/m/machine.cjs' daemon")).toBe('node');
    expect(registeredForm(LEGACY_WIN)).toBe('legacy-launcher');
    expect(registeredForm(LEGACY_UNIX)).toBe('legacy-launcher');
    expect(registeredForm(LEGACY_WRAPPER)).toBe('legacy-launcher-wrapper');
    expect(registeredForm('echo hi')).toBe('unknown');
  });

  it('a legacy job is still a machine job (disable must remove it), a foreign one is not', () => {
    for (const command of [LEGACY_WIN, LEGACY_WRAPPER, LEGACY_UNIX]) {
      expect(isMachineJob({ command, portFile: portFile() }, unixCtx())).toBe(true);
    }
    expect(isMachineJob({ command: 'echo hi', portFile: portFile() }, unixCtx())).toBe(false);
  });
});

describe('enable registers the node form, never a launcher', () => {
  it('a Unix install: the node directory in front of the PATH, absolute node, absolute bundle, no override, no staged folder', async () => {
    stub.script({ ensure: { stdout: 'added machine\n' } });
    const r = await enableStartup(unixCtx());
    expect(r.command).toBe(nodeCommand());
    expect(r.form).toBe('node');
    expect(r.command).not.toMatch(/LAUNCHER_BUNDLE_OVERRIDE|wscript/);
    expect(existsSync(join(configDir, 'bin'))).toBe(false);
  });

  it('a Windows install with the platform package really installed next to the bundle: the quoted node and bundle, no PATH part, no wscript, no junction, nothing staged, the package untouched', async () => {
    stub.script({ ensure: { stdout: 'added machine\n' } });
    const nm = join(root, 'npm', 'node_modules', '@wadeck-app');
    const platformPackage = join(nm, 'machine-cli-win32-x64');
    mkdirSync(platformPackage, { recursive: true });
    mkdirSync(join(nm, 'machine-cli'), { recursive: true });
    writeFileSync(join(platformPackage, 'machine.exe'), 'LAUNCHER');
    writeFileSync(join(platformPackage, 'package.json'), JSON.stringify({ name: '@wadeck-app/machine-cli-win32-x64', version: '2026.11.20-1-abcdef0' }));
    const bundle = join(nm, 'machine-cli', 'machine.cjs');
    writeFileSync(bundle, '// bundle');
    const r = await enableStartup({ ...unixCtx(), platform: 'win32', execPath: 'C:\\Program Files\\nodejs\\node.exe', bundlePath: bundle });
    expect(r.command).toBe(`"C:\\Program Files\\nodejs\\node.exe" "${bundle}" daemon --config-dir "${configDir}"`);
    expect(r.command).not.toMatch(/PATH=|machine\.exe|wscript/);
    expect(r.form).toBe('node');
    expect(existsSync(join(configDir, 'bin'))).toBe(false);
    expect(readdirSync(platformPackage).sort()).toEqual(['machine.exe', 'package.json']);
  });

  it('a script that is not a bundle is still refused with the fix', async () => {
    await expect(enableStartup(unixCtx({ bundlePath: '/repo/src/bin.ts' }))).rejects.toThrow(/npm run bundle/);
    expect(stub.calls()).toEqual([]);
  });

  it('the stored legacy job is replaced: enable on a legacy job says `updated` with the node command', async () => {
    stub.script({ ensure: { stdout: 'updated machine\n' } });
    const r = await enableStartup(unixCtx());
    expect(stub.calls()[0]).toContain(nodeCommand());
    expect(r.action).toBe('updated');
  });

  it('restartIfChanged false (an automatic update): `ensure` is called WITHOUT --restart-if-changed; default keeps it', async () => {
    stub.script({ ensure: { stdout: 'updated machine\n' } });
    await enableStartup(unixCtx({ restartIfChanged: false }));
    expect(stub.calls()[0]).not.toContain('--restart-if-changed');
    expect(stub.calls()[0]).toContain('--restart-on-exit');
    await enableStartup(unixCtx());
    expect(stub.calls()[1]).toContain('--restart-if-changed');
  });
});

describe('the staged launchers of an older release', () => {
  const staged = (stamp: string) => join(configDir, 'bin', stamp, 'machine');

  it('are removed only AFTER orch ensure returned 0 (the stored job may still name them until then)', async () => {
    mkdirSync(join(configDir, 'bin', '0.9.0'), { recursive: true });
    writeFileSync(staged('0.9.0'), 'OLD');
    stub.script({ ensure: { stdout: 'updated machine\n' } });
    process.env.ORCH_STUB_WATCH = staged('0.9.0');
    const r = await enableStartup(unixCtx());
    expect(stub.watched()).toEqual(['exists']);
    expect(existsSync(join(configDir, 'bin'))).toBe(false);
    expect(r.pruned).toEqual({ removed: ['0.9.0'], skipped: [] });
  });

  it.each([1, 2, 4, 7])('orch ensure exit %i: nothing is removed', async (code) => {
    mkdirSync(join(configDir, 'bin', '0.9.0'), { recursive: true });
    writeFileSync(staged('0.9.0'), 'OLD');
    stub.script({ ensure: { code, stderr: 'boom' } });
    await expect(enableStartup(unixCtx())).rejects.toThrow();
    expect(existsSync(staged('0.9.0'))).toBe(true);
  });

  it('one that cannot be removed (a running image on Windows) is reported as skipped, enable still succeeds', async () => {
    mkdirSync(join(configDir, 'bin', '0.9.0'), { recursive: true });
    stub.script({ ensure: { stdout: 'updated machine\n' } });
    const fs = {
      ...realFs,
      rmSync: () => {
        throw new Error('EBUSY');
      },
    };
    const r = await enableStartup(unixCtx({ binary: { fs } }));
    expect(r.pruned).toEqual({ removed: [], skipped: ['0.9.0'] });
  });

  it('CLI enable says what was removed and what is kept', async () => {
    mkdirSync(join(configDir, 'bin', '0.9.0'), { recursive: true });
    stub.script({ ensure: { stdout: 'updated machine\n' } });
    const r = await cli(configDir, ['startup', 'enable', '--no-start', '--verbose'], undefined, { startup: unixCtx() });
    expect(r.code, r.err).toBe(0);
    expect(r.err).toMatch(/form node \+ bundle/);
    expect(r.err).toMatch(/removed .*launcher.*0\.9\.0/);
    expect(r.out + r.err).not.toContain('wscript');
  });
});

describe('status', () => {
  it('a stored launcher command is outdated and labelled legacy, with the fix', async () => {
    stub.script(shown(LEGACY_UNIX));
    const s = await startupStatus(unixCtx());
    expect(s).toMatchObject({ exists: true, upToDate: false, registeredForm: 'legacy-launcher', expectedForm: 'node' });
    const text = await cli(configDir, ['startup', 'status', '--verbose'], undefined, { startup: unixCtx() });
    expect(text.err).toMatch(/registered form .*legacy/);
    expect(text.out).toMatch(/OUTDATED: run `machine startup enable`/);
  });

  it('a stored wscript wrapper is legacy-launcher-wrapper', async () => {
    stub.script(shown(LEGACY_WRAPPER));
    expect(await startupStatus(unixCtx())).toMatchObject({ upToDate: false, registeredForm: 'legacy-launcher-wrapper' });
  });

  it('a stored node job equal to the expected command is up to date', async () => {
    stub.script(shown(nodeCommand()));
    expect(await startupStatus(unixCtx({ pathExists: () => true }))).toMatchObject({ upToDate: true, registeredForm: 'node' });
  });

  it('a stored node whose file no longer exists (nvm uninstall) is reported with the path, and the CLI warns with the fix', async () => {
    const old = `'/home/u/.nvm/versions/node/v22.1.0/bin/node' '${BUNDLE}' daemon --config-dir '${configDir}'`;
    stub.script(shown(old));
    const missing = (p: string) => p !== '/home/u/.nvm/versions/node/v22.1.0/bin/node';
    const s = await startupStatus(unixCtx({ pathExists: missing }));
    expect(s.storedNode).toEqual({ path: '/home/u/.nvm/versions/node/v22.1.0/bin/node', exists: false });
    expect(s.upToDate).toBe(false);
    const r = await cli(configDir, ['startup', 'status'], undefined, { startup: unixCtx({ pathExists: missing }) });
    expect(r.err).toMatch(/\[warn\].*v22\.1\.0\/bin\/node.*no longer exists.*machine startup enable/s);
  });

  it('a stored node that exists produces no warning', async () => {
    stub.script(shown(nodeCommand()));
    const r = await cli(configDir, ['startup', 'status'], undefined, { startup: unixCtx({ pathExists: () => true }) });
    expect(r.err).not.toContain('no longer exists');
  });

  it('enable at update time re-registers the job when the node path changed (new execPath, same bundle)', async () => {
    stub.script({ ...shown(`'/old/node' '${BUNDLE}' daemon --config-dir '${configDir}'`), ensure: { stdout: 'updated machine\n' } });
    const r = await enableStartup(unixCtx());
    expect(r.action).toBe('updated');
    expect(stub.calls().find((c) => c[0] === 'ensure')).toContain(nodeCommand());
  });

  it('a stored node form WITH the PATH part names its node (storedNode) and is up to date', async () => {
    stub.script(shown(nodeCommand()));
    const s = await startupStatus(unixCtx({ pathExists: (p) => p === NODE }));
    expect(s.storedNode).toEqual({ path: NODE, exists: true });
    expect(s.upToDate).toBe(true);
  });
});

describe('which stored commands are the node form (review L3)', () => {
  it('node, nodejs, node24, node24.exe and any first program with a bundle script and `daemon` are the node form by NAME', () => {
    expect(registeredForm("'/usr/bin/nodejs' '/b/machine.cjs' daemon")).toBe('node');
    expect(registeredForm('"C:\\n\\node24.exe" "C:\\b\\machine.cjs" daemon --config-dir "C:\\c"')).toBe('node');
    expect(registeredForm("'/opt/node-24/bin/node24' '/b/machine.mjs' daemon")).toBe('node');
    expect(registeredForm(`${PATH_PART} '/usr/bin/nodejs' '/b/machine.js' daemon`)).toBe('node');
  });

  it('an unusual program name is the node form only when it is the node that runs on THIS machine (execPath), else unknown', () => {
    const command = "'/opt/runtime/bin/runner' '/b/machine.cjs' daemon";
    expect(registeredForm(command)).toBe('unknown');
    expect(registeredForm(command, '/opt/runtime/bin/runner')).toBe('node');
    expect(registeredForm(command, '/opt/other/runner')).toBe('unknown');
  });

  it('a program that is not node, followed by a script, is unknown; a launcher named machine WITHOUT a script stays legacy', () => {
    expect(registeredForm("'/bin/sh' '/b/x.cjs' daemon")).toBe('unknown');
    expect(registeredForm("'/usr/bin/node' '/b/evil.py' daemon")).toBe('unknown');
    expect(registeredForm("'/cfg/bin/1/machine' daemon")).toBe('legacy-launcher');
  });

  it('disable refuses a job of an unknown form with the command and the manual fix', async () => {
    stub.script({ show: { stdout: JSON.stringify({ command: "'/bin/sh' '/b/x.cjs' daemon", liveness: { strategy: 'portFile', portFile: portFile() } }) } });
    await expect(disableStartup(unixCtx())).rejects.toThrow(/was not created by machine.*orch remove machine/s);
    expect(stub.calls().map((c) => c[0])).toEqual(['show']);
  });

  it('disable removes a job whose first program is this execPath, whatever its name', async () => {
    const odd = "'/opt/runtime/bin/runner' '/b/machine.cjs' daemon";
    stub.script({ ...shown(odd), kill: { stdout: 'Job "machine" is not running\n' }, remove: { stdout: 'removed machine\n' } });
    const r = await disableStartup(unixCtx({ execPath: '/opt/runtime/bin/runner' }));
    expect(r.outcome).toBe('removed');
  });
});

describe('quoting of hostile characters in the node form (review L1, L2, G3)', () => {
  const win = (execPath: string, scriptPath: string): DaemonSource => ({ platform: 'win32', execPath, scriptPath });
  const unix = (execPath: string, scriptPath: string): DaemonSource => ({ platform: 'linux', execPath, scriptPath });

  it('win32: & and ^ stay literal inside the double quotes of the node, the bundle and the config dir', () => {
    expect(daemonCommand(win('C:\\a&b\\node.exe', 'C:\\x^y\\machine.cjs'), 'D:\\c&d^e')).toBe('"C:\\a&b\\node.exe" "C:\\x^y\\machine.cjs" daemon --config-dir "D:\\c&d^e"');
  });

  it('win32: a double quote, a percent sign and a line break are refused, naming the fix, for each of the three paths', () => {
    for (const bad of ['"', '%', '\n', '\r']) {
      expect(() => daemonCommand(win(`C:\\a${bad}b\\node.exe`, 'C:\\m.cjs'))).toThrow(StartupError);
      expect(() => daemonCommand(win('C:\\node.exe', `C:\\a${bad}b.cjs`))).toThrow(/move machine/);
      expect(() => daemonCommand(win('C:\\node.exe', 'C:\\m.cjs'), `D:\\a${bad}b`)).toThrow(/move machine/);
    }
  });

  it('win32: a config dir that ends with a backslash (a drive root) is quoted with the backslash doubled, so the closing quote is not escaped', () => {
    expect(daemonCommand(win('C:\\node.exe', 'C:\\m.cjs'), 'D:\\')).toBe('"C:\\node.exe" "C:\\m.cjs" daemon --config-dir "D:\\\\"');
    expect(quoteArg('D:\\a\\\\', 'win32')).toBe('"D:\\a\\\\\\\\"');
    // An inner backslash before a non-quote character is left alone.
    expect(quoteArg('D:\\a\\b', 'win32')).toBe('"D:\\a\\b"');
  });

  it('posix: $ ` & ; ^ and a trailing backslash stay literal inside the single quotes, and the PATH part carries the node directory as is', () => {
    const command = daemonCommand(unix('/n$HOME/`x`/bin/node', '/b&c;d/machine.cjs'), '/c^d\\');
    expect(command).toBe(`PATH='/n$HOME/\`x\`/bin':"\${PATH:-/usr/local/bin:/usr/bin:/bin}" '/n$HOME/\`x\`/bin/node' '/b&c;d/machine.cjs' daemon --config-dir '/c^d\\'`);
  });

  it('posix: a single quote in the node, its directory, the bundle or the config dir is refused with the path and the fix (orch cannot carry it)', () => {
    for (const source of [unix("/it's/bin/node", '/b/machine.cjs'), unix('/bin/node', "/it's/machine.cjs")]) {
      expect(() => daemonCommand(source)).toThrow(/single quote.*move machine/s);
    }
    expect(() => daemonCommand(unix('/bin/node', '/b/machine.cjs'), "/it's/cfg")).toThrow(/single quote.*move machine/s);
    expect(() => quoteArg("/it's/x", 'linux')).toThrow(/single quote/);
  });

  it('posix: a line break or a control character in a path is refused', () => {
    expect(() => daemonCommand(unix('/bin/node', '/b/ma\nchine.cjs'))).toThrow(/line break|control character/);
    expect(() => daemonCommand(unix('/bin/no\rde', '/b/machine.cjs'))).toThrow(/line break|control character/);
    expect(() => daemonCommand(unix('/bin/node', '/b/machine.cjs'), '/c\u0000d')).toThrow(/control character/);
  });

  it('the Windows node form has no PATH part, whatever the node directory', () => {
    expect(daemonCommand(win('C:\\node dir\\node.exe', 'C:\\m.cjs'))).not.toContain('PATH');
  });
});

describe('`machine startup enable` run by a person on a legacy job (review M3, L7)', () => {
  // The daemon is up for enable: a port file with a live pid (the test of orch's portFile liveness).
  beforeEach(() => {
    writeFileSync(portFile(), JSON.stringify({ pid: 4242, port: 1, peerPort: 2 }));
  });
  const up = (over: Partial<StartupContext> = {}) => unixCtx({ isAlive: () => true, ...over });
  const activity = (holds: number, running: number) => async () => ({ holds, running });
  const daemon = (over: Partial<{ version: () => Promise<string | undefined>; activity: () => Promise<{ holds: number; running: number }> }>) => ({
    version: async () => '2026.11.1-1-aaaaaaa' as string | undefined,
    quit: async () => undefined,
    ...over,
  });

  it('warns BEFORE `orch ensure` (which restarts the daemon): the held requests and running commands are counted', async () => {
    let callsAtWarning: string[] = [];
    stub.script({ ...shown(LEGACY_UNIX), ensure: { stdout: 'updated machine\n' } });
    const r = await cli(configDir, ['startup', 'enable'], undefined, {
      startup: up(),
      cliMeta: {
        postUpdate: {
          daemon: daemon({
            activity: async () => {
              callsAtWarning = stub.calls().map((c) => c[0]!);
              return { holds: 2, running: 1 };
            },
          }),
        },
      },
    });
    expect(r.code, r.err).toBe(0);
    expect(callsAtWarning).not.toContain('ensure');
    expect(r.err).toMatch(/\[warn\].*migrating the startup job.*restarts the daemon now/s);
    expect(r.err).toMatch(/2 caller\(s\) waiting for approval/);
    expect(r.err).toMatch(/1 running command\(s\)/);
  });

  it('no daemon up (no live pid in the port file): nothing to cut, no warning and no extra orch call', async () => {
    stub.script({ ...shown(LEGACY_UNIX), ensure: { stdout: 'updated machine\n' } });
    const r = await cli(configDir, ['startup', 'enable', '--no-start'], undefined, { startup: unixCtx({ isAlive: () => false }), cliMeta: { postUpdate: { daemon: daemon({ activity: activity(5, 5) }) } } });
    expect(r.code, r.err).toBe(0);
    expect(r.err).not.toMatch(/migrating/);
    expect(stub.calls().map((c) => c[0])).toEqual(['ensure']);
  });

  it('a node form job is not warned about (enable restarts nothing that this migration changes)', async () => {
    stub.script({ ...shown(nodeCommand()), ensure: { stdout: 'unchanged machine\n' } });
    const r = await cli(configDir, ['startup', 'enable'], undefined, { startup: up(), cliMeta: { postUpdate: { daemon: daemon({ activity: activity(5, 5) }) } } });
    expect(r.code, r.err).toBe(0);
    expect(r.err).not.toMatch(/migrating/);
  });

  it('a daemon that cannot be queried is reported with its cause, and enable goes on', async () => {
    stub.script({ ...shown(LEGACY_UNIX), ensure: { stdout: 'updated machine\n' } });
    const r = await cli(configDir, ['startup', 'enable'], undefined, {
      startup: up(),
      cliMeta: {
        postUpdate: {
          daemon: daemon({
            version: async () => {
              throw new Error('ECONNREFUSED 127.0.0.1:5999');
            },
          }),
        },
      },
    });
    expect(r.code, r.err).toBe(0);
    expect(r.err).toMatch(/\[warn\].*cannot ask the daemon.*ECONNREFUSED 127\.0\.0\.1:5999/s);
  });

  it('a daemon that cannot say its activity is said, not silent', async () => {
    stub.script({ ...shown(LEGACY_UNIX), ensure: { stdout: 'updated machine\n' } });
    const r = await cli(configDir, ['startup', 'enable'], undefined, {
      startup: up(),
      cliMeta: {
        postUpdate: {
          daemon: daemon({
            activity: async () => {
              throw new Error('Unknown command: updateActivity');
            },
          }),
        },
      },
    });
    expect(r.err).toMatch(/\[warn\].*cannot tell whether the daemon.*holds requests.*Unknown command/s);
  });

  it('--json: the warning goes to stderr, stdout stays one JSON document', async () => {
    stub.script({ ...shown(LEGACY_UNIX), ensure: { stdout: 'updated machine\n' } });
    const r = await cli(configDir, ['startup', 'enable', '--json'], undefined, { startup: up(), cliMeta: { postUpdate: { daemon: daemon({ activity: activity(1, 0) }) } } });
    expect(r.code, r.err).toBe(0);
    expect(() => JSON.parse(r.out)).not.toThrow();
    expect(r.err).toMatch(/1 caller\(s\)/);
  });
});

describe('the leftovers of the staged launchers (review L4, M2, L5)', () => {
  it('disable removes <configDir>/bin (the staged folders) once the job is removed, and says so', async () => {
    mkdirSync(join(configDir, 'bin', '0.9.0'), { recursive: true });
    writeFileSync(join(configDir, 'bin', '0.9.0', 'machine'), 'OLD');
    stub.script({ ...shown(LEGACY_UNIX), kill: { stdout: 'Job "machine" is not running\n' }, remove: { stdout: 'removed machine\n' } });
    const r = await cli(configDir, ['startup', 'disable', '--verbose'], undefined, { startup: unixCtx() });
    expect(r.code, r.err).toBe(0);
    expect(existsSync(join(configDir, 'bin'))).toBe(false);
    expect(r.err).toMatch(/removed the staged launchers.*0\.9\.0/);
  });

  it('disable of a job it does not own removes nothing, bin included', async () => {
    mkdirSync(join(configDir, 'bin', '0.9.0'), { recursive: true });
    stub.script({ show: { stdout: JSON.stringify({ command: 'echo hi', liveness: { strategy: 'portFile', portFile: portFile() } }) } });
    await expect(disableStartup(unixCtx())).rejects.toThrow(/not created by machine/);
    expect(existsSync(join(configDir, 'bin', '0.9.0'))).toBe(true);
  });

  it('when the job is already absent disable still clears the leftovers (they are ours and unused)', async () => {
    mkdirSync(join(configDir, 'bin', '0.9.0'), { recursive: true });
    stub.script({ show: { code: 3, stderr: 'no such job' } });
    const r = await disableStartup(unixCtx());
    expect(r.outcome).toBe('absent');
    expect(existsSync(join(configDir, 'bin'))).toBe(false);
  });

  it('a user folder in bin is never removed: it is named as left alone, and bin stays', async () => {
    mkdirSync(join(configDir, 'bin', '0.9.0'), { recursive: true });
    mkdirSync(join(configDir, 'bin', 'my notes'), { recursive: true });
    stub.script({ ensure: { stdout: 'updated machine\n' } });
    const r = await cli(configDir, ['startup', 'enable', '--no-start', '--verbose'], undefined, { startup: unixCtx() });
    expect(r.code, r.err).toBe(0);
    expect(existsSync(join(configDir, 'bin', 'my notes'))).toBe(true);
    expect(existsSync(join(configDir, 'bin', '0.9.0'))).toBe(false);
    expect(r.err).toMatch(/left alone.*my notes/);
  });

  it('a staged folder partly removed is said so, with the files already gone and the fix', async () => {
    mkdirSync(join(configDir, 'bin', '0.9.0'), { recursive: true });
    writeFileSync(join(configDir, 'bin', '0.9.0', 'machine'), 'a');
    writeFileSync(join(configDir, 'bin', '0.9.0', 'machine-daemon.vbs'), 'b');
    stub.script({ ensure: { stdout: 'updated machine\n' } });
    const fs = {
      ...realFs,
      rmSync: (() => {
        realFs.rmSync(join(configDir, 'bin', '0.9.0', 'machine'));
        throw new Error('EBUSY');
      }) as typeof realFs.rmSync,
    };
    const r = await cli(configDir, ['startup', 'enable', '--no-start'], undefined, { startup: unixCtx({ binary: { fs } }) });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/partly removed.*0\.9\.0/s);
    expect(r.out).toMatch(/already removed|no longer/);
  });

  it('a symlinked bin is reported as a problem on enable, and nothing behind it is touched', async () => {
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(join(elsewhere, '0.9.0'), { recursive: true });
    realFs.symlinkSync(elsewhere, join(configDir, 'bin'), process.platform === 'win32' ? 'junction' : 'dir');
    stub.script({ ensure: { stdout: 'updated machine\n' } });
    const r = await cli(configDir, ['startup', 'enable', '--no-start'], undefined, { startup: unixCtx() });
    expect(r.code, r.err).toBe(0);
    expect(existsSync(join(elsewhere, '0.9.0'))).toBe(true);
    expect(r.out).toMatch(/\[warn\].*link/);
  });
});
