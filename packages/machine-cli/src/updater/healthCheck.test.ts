import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HEALTH_ARGS, healthEnv, machineHealthCheck } from './healthCheck.js';

// MACH-247: the health test of a staged update used `cli version`, which asks the registry (`npm view`) from a temp HOME that has no user npm config:
// the scope mapping of @wadeck-app was lost (registry.npmjs.org, 404) and the 15 s limit expired. It now runs a command that needs no network,
// and whatever npm it starts sees the same configuration as the real install.

describe('healthEnv', () => {
  const base = { PATH: '/bin', HOME: '/home/u', USERPROFILE: 'C:\\Users\\u', UPDATER_FORCE: '1', UPDATER_SELF_CHECK_CMD: 'x', UPDATER_MANUAL: '1' };

  it('isolates the config dirs, switches the updater off, and drops the forcing variables', () => {
    const env = healthEnv(base, '/tmp/h');
    expect(env.XDG_CONFIG_HOME).toBe(join('/tmp/h', '.config'));
    expect(env.APPDATA).toBe(join('/tmp/h', 'AppData', 'Roaming'));
    expect(env.UPDATER_DISABLE).toBe('1');
    expect(env.UPDATER_FORCE).toBeUndefined();
    expect(env.UPDATER_SELF_CHECK_CMD).toBeUndefined();
    expect(env.UPDATER_MANUAL).toBeUndefined();
  });

  it('keeps the SAME npm user configuration as the real install (registry, scope mapping, token): HOME and USERPROFILE are the real ones', () => {
    const env = healthEnv(base, '/tmp/h');
    expect(env.HOME).toBe('/home/u');
    expect(env.USERPROFILE).toBe('C:\\Users\\u');
  });

  it('passes the npm variables of the real environment on unchanged', () => {
    const env = healthEnv({ ...base, npm_config_userconfig: '/etc/my-config', NPM_CONFIG_REGISTRY: 'https://r.example' }, '/tmp/h');
    expect(env.npm_config_userconfig).toBe('/etc/my-config');
    expect(env.NPM_CONFIG_REGISTRY).toBe('https://r.example');
  });
});

describe('machineHealthCheck', () => {
  const dir = mkdtempSync(join(tmpdir(), 'health-test-'));
  const entry = (name: string, body: string): string => {
    const file = join(dir, name);
    writeFileSync(file, body);
    return file;
  };
  const input = (file: string, version = '1.2.3', timeoutMs = 5000) => ({ pkgName: 'p', version, packageDir: dir, entry: file, configDir: dir, timeoutMs });

  it('runs a command that needs no registry: --version, never `cli version`', () => {
    expect(HEALTH_ARGS).toEqual(['--version']);
  });

  it('passes when the staged entry prints its version as a whole token', async () => {
    const file = entry('ok.js', "process.stdout.write(process.argv.slice(2).join(' ') + ' 1.2.3\\n')");
    const r = await machineHealthCheck(input(file));
    expect(r.ok).toBe(true);
    expect(r.output).toContain('--version');
  });

  it('fails with the output when the version printed is another one', async () => {
    const file = entry('other.js', "console.log('1.2.4')");
    const r = await machineHealthCheck(input(file));
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/1\.2\.3/);
  });

  it('fails with the exit code and the output when the entry crashes', async () => {
    const file = entry('crash.js', "console.error('boom'); process.exit(3)");
    const r = await machineHealthCheck(input(file));
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/exit 3.*boom/s);
  });

  it('fails with a clear message on a timeout (the child is stopped)', async () => {
    const file = entry('hang.js', 'setInterval(() => {}, 1000)');
    const r = await machineHealthCheck(input(file, '1.2.3', 300));
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/timed out after 300ms/);
  });

  it('cleans up', () => rmSync(dir, { recursive: true, force: true }));
});
