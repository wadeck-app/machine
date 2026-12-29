import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import { readMachine } from './identity.js';
import { appVersion } from './version.js';
import { recordAppCoreStatus } from './appCoreStatus.js';
import { parseJsonObject } from '@wadeck-app/machine-core';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-cli-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await runCli([...args, '--config-dir', dir], { stdout: (t) => (out += t), stderr: (t) => (err += t) });
  return { code, out, err };
}

describe('machine init / status', () => {
  it('status before init fails with the command to run', async () => {
    const r = await run('status');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/machine init --name/);
    expect(r.err).toMatch(/machine setup <relay>.*machine join <relay>/s);
  });

  it('init prints the name (the uuid is in the log and in --json), never the private key', async () => {
    const r = await run('init', '--name', 'desktop');
    expect(r.code).toBe(0);
    const m = readMachine(dir);
    expect(r.out).toContain('desktop');
    expect(r.out).not.toContain(m.uuid);
    expect(r.out + r.err).not.toContain(Buffer.from(m.identity.privateKeyPkcs8).toString('base64url'));
  });

  it('init without --name takes the computer name (decision 52; the derivation is tested with an injected computer name in firstRun.test.ts)', async () => {
    const r = await run('init');
    expect(r.code, r.err).toBe(0);
    expect(readMachine(dir).name).toMatch(/^[a-z0-9][a-z0-9-]{0,31}$/);
    expect(r.err).toMatch(/\[info\].*computer name/);
  });

  it('init twice fails and says the machine is already initialized', async () => {
    await run('init', '--name', 'desktop');
    const r = await run('init', '--name', 'desktop');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/already initialized/);
  });

  it('status --json is machine-readable and says the machine is not enrolled yet', async () => {
    await run('init', '--name', 'desktop');
    const r = await run('status', '--json');
    expect(r.code).toBe(0);
    const s = JSON.parse(r.out) as { name: string; enrolled: boolean; uuid: string };
    expect(s).toMatchObject({ name: 'desktop', enrolled: false });
    expect(s.uuid).toBe(readMachine(dir).uuid);
  });

  it('status in text says what is missing, not just that something is', async () => {
    await run('init', '--name', 'desktop');
    const r = await run('status');
    expect(r.out).toMatch(/not enrolled/);
    expect(r.out).toMatch(/machine admin pin/);
  });
});

describe('machine list / resolve / alias', () => {
  it('list before enrollment shows this machine and states there are no peers because enrollment is missing', async () => {
    await run('init', '--name', 'desktop');
    const r = await run('list');
    expect(r.code).toBe(0);
    expect(r.out).toContain('desktop');
    expect(r.out).toMatch(/not enrolled/);
  });

  it('list --json returns self and an empty peer list', async () => {
    await run('init', '--name', 'desktop');
    const r = await run('list', '--json');
    const l = JSON.parse(r.out) as { self: { name: string }; peers: unknown[]; enrolled: boolean };
    expect(l.self.name).toBe('desktop');
    expect(l.peers).toEqual([]);
    expect(l.enrolled).toBe(false);
  });

  it('resolve finds this machine by its name and by a UUID prefix', async () => {
    await run('init', '--name', 'desktop');
    const uuid = readMachine(dir).uuid;
    expect((await run('resolve', 'desktop')).out).toContain(uuid);
    expect((await run('resolve', uuid.slice(0, 6))).out).toContain(uuid);
  });

  it('resolve of an unknown machine exits 3 and lists what is known', async () => {
    await run('init', '--name', 'desktop');
    const r = await run('resolve', 'nas');
    expect(r.code).toBe(3);
    expect(r.err).toMatch(/unknown machine "nas".*desktop/);
  });

  it('`machine alias` is removed: every form exits 2 and says where aliases are now (loud, never a silent no-op)', async () => {
    await run('init', '--name', 'desktop');
    for (const argv of [['alias'], ['alias', 'list'], ['alias', 'list', '--json'], ['alias', 'set', 'home', 'desktop'], ['alias', 'rm', 'home'], ['alias', '--help']]) {
      const r = await run(...argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.out, argv.join(' ')).toBe('');
      expect(r.err, argv.join(' ')).toMatch(/local aliases were removed/);
      expect(r.err, argv.join(' ')).toMatch(/machine admin alias set <alias> <machine>/);
    }
    // Nothing was stored by the refused commands.
    expect((await run('resolve', 'home')).code).toBe(3);
  });

  it('--replace is not an option any more (it only repointed a local alias)', async () => {
    await run('init', '--name', 'desktop');
    const r = await run('resolve', 'desktop', '--replace');
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--replace/);
  });

  it('an alias left in state.json by an older build is ignored, kept, and named in ONE warning per run', async () => {
    await run('init', '--name', 'desktop');
    const uuid = readMachine(dir).uuid;
    const file = join(dir, 'state.json');
    const content = JSON.stringify({ v: 1, aliases: { home: uuid } });
    writeFileSync(file, content);
    const r = await run('resolve', 'home');
    // Ignored: "home" means nothing here any more.
    expect(r.code).toBe(3);
    expect(r.err.match(/\[warn\] local aliases were removed/g)).toHaveLength(1);
    expect(r.err).toContain(file);
    expect(r.err).toContain(`machine admin alias set home ${uuid}`);
    // Kept: never deleted or rewritten.
    expect(readFileSync(file, 'utf8')).toBe(content);
    // The other commands say it too, once each, and `--json` stdout stays clean JSON.
    const status = await run('list', '--json');
    expect(status.err.match(/\[warn\] local aliases were removed/g)).toHaveLength(1);
    expect(() => JSON.parse(status.out)).not.toThrow();
    // Without the file, no warning.
    writeFileSync(file, '{"v":1,"aliases":{}}');
    expect((await run('resolve', 'desktop')).err).not.toMatch(/local aliases/);
  });
});

describe('machine usage', () => {
  it('prints help with the exit codes and exits 0', async () => {
    const r = await run('--help');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/init/);
    expect(r.out).toMatch(/exit codes/i);
  });

  it('--version prints the version alone on stdout, exits 0, needs no daemon, no network and no config folder', async () => {
    const r = await run('--version');
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${appVersion()}\n`);
    expect(r.err).toBe('');
    expect((await run('--version', '--json')).out).toBe(`${appVersion()}\n`);
  });

  it('machine ping is in the Getting started section and in the command list', async () => {
    const out = (await run('--help')).out;
    expect(out.slice(out.indexOf('Commands:'))).toMatch(/\n {2}ping \[<machine>\] +check the path/);
    expect((await run('help', 'ping')).out).toContain("ping [<machine>] [--count <n>]");
    expect((await run('help', 'options')).out).toMatch(/--count <n> +rounds of/);
  });

  it('--version is in the help', async () => {
    expect((await run('--help')).out).toMatch(/--version, -v\s+print the version/);
  });

  it('-v behaves as --version and the help lists it', async () => {
    const r = await run('-v');
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${appVersion()}\n`);
    expect(r.err).toBe('');
    expect((await run('--help')).out).toMatch(/--version, -v\s+print the version/);
  });

  it('an unknown command exits 2 and points to --help', async () => {
    const r = await run('frobnicate');
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unknown command "frobnicate"\..*Fix: machine --help/s);
  });

  it('no command at all prints the help on stderr and exits 2', async () => {
    const r = await run();
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^\[fail\] no command given\.\nFix: machine --help\n/);
  });
});

describe('machine strictness', () => {
  it.each([['status', 'foo'], ['list', 'bar'], ['init', 'desktop']])('refuses a stray argument for %s: %s', async (...args) => {
    const r = await run(...args);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unexpected argument/);
  });

  it('no command says so before showing the help', async () => {
    const r = await run();
    expect(r.err).toMatch(/^\[fail\] no command given/);
    expect(r.err).not.toMatch(/Usage: machine - private/);
  });
});

describe('machine admin', () => {
  async function runWith(prompt: (label: string) => Promise<string>, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
    let out = '';
    let err = '';
    const code = await runCli([...args, '--config-dir', dir], { stdout: (t) => (out += t), stderr: (t) => (err += t), prompt }, { MACHINE_PASSPHRASE: 'ignored-value' });
    return { code, out, err };
  }
  const never = async () => {
    throw new Error('the prompt must not be asked');
  };

  it('admin init prints the passphrase once, tells to store it, and warns about an ignored environment variable', async () => {
    const r = await runWith(never, 'admin', 'init', '--generate');
    expect(r.code).toBe(0);
    // The passphrase goes to the terminal channel (stderr), never to stdout where a redirect or a log would keep it.
    expect(r.out).not.toMatch(/[A-Z0-9]{4}-[A-Z0-9]{4}/);
    expect(r.err).toMatch(/shown once/i);
    expect(r.err).toMatch(/MACHINE_PASSPHRASE is set but ignored/);
    expect(r.err + r.out).not.toContain('ignored-value');
  });

  it('admin init twice fails', async () => {
    await runWith(never, 'admin', 'init', '--generate');
    const r = await runWith(never, 'admin', 'init', '--generate');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/already exists/);
  });

  it('refuses a passphrase given as an option and says why', async () => {
    const r = await runWith(never, 'admin', 'sign-policy', 'x.json', '--passphrase', 'hunter2');
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/passphrase is never taken from the command line.*Fix: machine admin sign-policy x\.json/is);
    expect(r.err).not.toContain('hunter2');
  });

  it('sign-policy shows the summary on stderr, asks the prompt, writes the signed document', async () => {
    const init = await runWith(never, 'admin', 'init', '--generate');
    const passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
    expect(passphrase.length).toBeGreaterThan(20);
    const draft = join(dir, 'draft.json');
    const out = join(dir, 'signed.json');
    writeFileSync(
      draft,
      JSON.stringify({ v: 1, target: '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab', version: 1, baseVersion: 0, defaults: [{ shell: 'cmd', command: 'ipconfig' }], peers: {} }),
    );
    const r = await runWith(async () => passphrase, 'admin', 'sign-policy', draft, '--no-distribute', '--out', out);
    // Offline file mode (--no-distribute): signed and written, the line says it was not distributed, exit 0.
    expect(r.code, r.err).toBe(0);
    expect(r.err).toMatch(/not sent \(--no-distribute\)/);
    expect(r.err).toContain('"ipconfig"');
    const signed = JSON.parse(readFileSync(out, 'utf8')) as { body: { version: number }; signature: string };
    expect(signed.body.version).toBe(1);
    expect(signed.signature.length).toBeGreaterThan(20);
    expect(r.out + r.err).not.toContain(passphrase);
    // MACH-149: the signed policy leaves ONE admin-policy-signed audit line (counts only, never the command), written in-process because no daemon runs here.
    const audit = readFileSync(join(dir, 'audit.log'), 'utf8');
    expect(audit.match(/admin-policy-signed/g)).toHaveLength(1);
    expect(audit).toContain('"delivery":"offline"');
    expect(audit).toContain('"added":1');
    expect(audit).not.toContain('ipconfig');
    expect(audit).not.toContain(passphrase);
  });

  it('sign-policy without an interactive terminal fails with the reason', async () => {
    await runWith(never, 'admin', 'init', '--generate');
    const draft = join(dir, 'draft.json');
    writeFileSync(draft, JSON.stringify({ v: 1, target: '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab', version: 1, baseVersion: 0, defaults: [], peers: {} }));
    let err = '';
    const code = await runCli(['admin', 'sign-policy', draft, '--config-dir', dir], { stdout: () => undefined, stderr: (t) => (err += t) }, {});
    expect(code).toBe(1);
    expect(err).toMatch(/interactive terminal/);
  });

  it('a wrong passphrase exits 1 with a clear message', async () => {
    await runWith(never, 'admin', 'init', '--generate');
    const draft = join(dir, 'draft.json');
    writeFileSync(draft, JSON.stringify({ v: 1, target: '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab', version: 1, baseVersion: 0, defaults: [], peers: {} }));
    const r = await runWith(async () => 'definitely not the passphrase', 'admin', 'sign-policy', draft);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/wrong passphrase/);
  });
});

describe('machine admin (review hardening)', () => {
  const never = async () => {
    throw new Error('the prompt must not be asked');
  };
  async function runWith(prompt: (label: string) => Promise<string>, args: string[], env: Record<string, string | undefined> = {}) {
    let out = '';
    let err = '';
    const code = await runCli([...args, '--config-dir', dir], { stdout: (t) => (out += t), stderr: (t) => (err += t), prompt }, env);
    return { code, out, err };
  }
  const draftBody = JSON.stringify({ v: 1, target: '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab', version: 1, baseVersion: 0, defaults: [], peers: {} });

  it('admin init --json keeps the passphrase out of stdout', async () => {
    const r = await runWith(never, ['admin', 'init', '--generate', '--json']);
    expect(r.code).toBe(0);
    const parsed = parseJsonObject(r.out, 'the parsed JSON');
    expect(parsed).not.toHaveProperty('passphrase');
    expect(parsed.adminKeyId).toBeTruthy();
    expect(r.err).toMatch(/shown once/i);
  });

  it('names the variable that is actually set', async () => {
    const r = await runWith(never, ['admin', 'init', '--generate'], { MACHINE_ADMIN_PASSPHRASE: 'x' });
    expect(r.err).toMatch(/MACHINE_ADMIN_PASSPHRASE is set but ignored/);
    expect(r.err).not.toMatch(/MACHINE_PASSPHRASE is set/);
  });

  it('refuses a stray argument for admin init', async () => {
    const r = await runWith(never, ['admin', 'init', 'foo']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unexpected argument "foo"/);
  });

  it('refuses to overwrite --out before asking for the passphrase, and overwrites with --force', async () => {
    const init = await runWith(never, ['admin', 'init', '--generate']);
    const passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
    const draft = join(dir, 'draft.json');
    const out = join(dir, 'signed.json');
    writeFileSync(draft, draftBody);
    writeFileSync(out, 'precious');
    const refused = await runWith(never, ['admin', 'sign-policy', draft, '--out', out]);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/already exists.*--force/);
    expect(readFileSync(out, 'utf8')).toBe('precious');
    const forced = await runWith(async () => passphrase, ['admin', 'sign-policy', draft, '--no-distribute', '--out', out, '--force']);
    // Offline file mode: signed and written, exit 0.
    expect(forced.code).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toHaveProperty('signature');
  });
});

describe('machine status: app-core module registration (#198)', () => {
  async function statusWith(appCoreDir: string, json = false, verbose = false): Promise<{ code: number; out: string; err: string }> {
    let out = '';
    let err = '';
    const code = await runCli(['status', ...(json ? ['--json'] : []), ...(verbose ? ['--verbose'] : []), '--config-dir', dir], { stdout: (t) => (out += t), stderr: (t) => (err += t) }, { ...process.env, APP_CORE_CONFIG_DIR: appCoreDir });
    return { code, out, err };
  }

  it('app-core not installed: a [warn] line names the folder and the fix', async () => {
    await run('init', '--name', 'desktop');
    const missing = join(dir, 'no-app-core');
    const r = await statusWith(missing);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\[warn\] app-core module: app-core is not installed/);
    expect(r.out).toContain(missing);
    expect(r.out).toContain('machine cli register');
  });

  it('never attempted: a [warn] line with the command', async () => {
    await run('init', '--name', 'desktop');
    const appCore = join(dir, 'app-core');
    mkdirSync(appCore);
    const r = await statusWith(appCore);
    expect(r.out).toMatch(/\[warn\] app-core module: registration never attempted/);
  });

  it('failed: the recorded cause and the fix, and the document carries the state', async () => {
    await run('init', '--name', 'desktop');
    const appCore = join(dir, 'app-core');
    mkdirSync(appCore);
    recordAppCoreStatus(dir, { outcome: 'failed', stamp: appVersion(), detail: 'app-core refused the module', at: 1_700_000_000_000 });
    expect((await statusWith(appCore)).out).toMatch(/\[warn\] app-core module: registration failed .*app-core refused the module.*machine cli register/);
    const doc = JSON.parse((await statusWith(appCore, true)).out) as { appCoreModule: { state: string; detail: string } };
    expect(doc.appCoreModule).toMatchObject({ state: 'failed', detail: 'app-core refused the module' });
  });

  it('registered with this version: one line, no warning', async () => {
    await run('init', '--name', 'desktop');
    const appCore = join(dir, 'app-core');
    mkdirSync(appCore);
    recordAppCoreStatus(dir, { outcome: 'ok', stamp: appVersion(), at: 1_700_000_000_000 });
    const r = await statusWith(appCore);
    // Healthy: nothing on the screen, the line is in the log (`--verbose`).
    expect(r.out).not.toMatch(/app-core module/);
    const verbose = await statusWith(appCore, false, true);
    expect(verbose.err).toMatch(/^\[detail\] status: app-core module: registered, v/m);
  });
});
