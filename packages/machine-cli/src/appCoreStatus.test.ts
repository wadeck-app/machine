import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appCoreStatusFile, appCoreStatusView, readAppCoreStatus, recordAppCoreStatus } from './appCoreStatus.js';

// <configDir>/app-core-registration.json: the last outcome of the registration with app-core (not a secret), read by `machine status` and
// `machine cli self-check` without calling app-core.

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'machine-appcorestatus-'));
  roots.push(d);
  return d;
}
function installedAppCore(): string {
  const d = join(tmp(), 'app-core');
  mkdirSync(d);
  return d;
}

describe('recordAppCoreStatus / readAppCoreStatus', () => {
  it('round-trips the outcome, the stamp and the time', () => {
    const dir = tmp();
    recordAppCoreStatus(dir, { outcome: 'failed', stamp: '2026.12.01-001', detail: 'app-core refused it', at: 1_700_000_000_000 });
    expect(readAppCoreStatus(dir)).toEqual({ v: 1, outcome: 'failed', stamp: '2026.12.01-001', detail: 'app-core refused it', at: 1_700_000_000_000 });
  });

  it('is undefined when nothing was ever recorded', () => {
    expect(readAppCoreStatus(tmp())).toBeUndefined();
  });

  it('a damaged file is a loud error naming the path and the fix', () => {
    const dir = tmp();
    writeFileSync(appCoreStatusFile(dir), '{not json');
    expect(() => readAppCoreStatus(dir)).toThrow(/app-core-registration\.json.*machine cli register/);
  });

  it('a file of another shape is a loud error too', () => {
    const dir = tmp();
    writeFileSync(appCoreStatusFile(dir), JSON.stringify({ v: 1, outcome: 'maybe', stamp: 's', at: 1 }));
    expect(() => readAppCoreStatus(dir)).toThrow(/outcome/);
  });

  it('holds no secret: only the fields above', () => {
    const dir = tmp();
    recordAppCoreStatus(dir, { outcome: 'ok', stamp: 'x', at: 1 });
    expect(Object.keys(JSON.parse(readFileSync(appCoreStatusFile(dir), 'utf8'))).sort()).toEqual(['at', 'outcome', 'stamp', 'v']);
  });
});

describe('appCoreStatusView', () => {
  const NOW = 1_700_000_000_000;

  it('app-core not installed: said explicitly, with the fix, even when an older record says ok', () => {
    const dir = tmp();
    recordAppCoreStatus(dir, { outcome: 'ok', stamp: 'v1', at: NOW });
    const missing = join(tmp(), 'no-app-core');
    const v = appCoreStatusView({ configDir: dir, version: 'v1', appCoreConfigDir: missing });
    expect(v.state).toBe('not-installed');
    expect(v.warn).toBe(true);
    expect(v.line).toContain(missing);
    expect(v.line).toContain('app-core is not installed');
    expect(v.line).toContain('machine cli register');
  });

  it('never attempted: warns with the command', () => {
    const v = appCoreStatusView({ configDir: tmp(), version: 'v1', appCoreConfigDir: installedAppCore() });
    expect(v.state).toBe('never');
    expect(v.warn).toBe(true);
    expect(v.line).toContain('never attempted');
    expect(v.line).toContain('machine cli register');
  });

  it('ok: shows the stamp and no warning', () => {
    const dir = tmp();
    recordAppCoreStatus(dir, { outcome: 'ok', stamp: 'v1', at: NOW });
    const v = appCoreStatusView({ configDir: dir, version: 'v1', appCoreConfigDir: installedAppCore() });
    expect(v).toMatchObject({ state: 'ok', warn: false, stamp: 'v1', stale: false });
    expect(v.line).toContain('registered');
    expect(v.line).toContain('v1');
    expect(v.line).not.toContain('[warn]');
  });

  it('ok with another stamp than this install: stale, one line with the fix', () => {
    const dir = tmp();
    recordAppCoreStatus(dir, { outcome: 'ok', stamp: 'v1', at: NOW });
    const v = appCoreStatusView({ configDir: dir, version: 'v2', appCoreConfigDir: installedAppCore() });
    expect(v.state).toBe('ok');
    expect(v.stale).toBe(true);
    expect(v.line).toContain('v1');
    expect(v.line).toContain('v2');
    expect(v.line).toContain('machine cli register');
  });

  it('failed: cause and fix on one line', () => {
    const dir = tmp();
    recordAppCoreStatus(dir, { outcome: 'failed', stamp: 'v1', detail: 'app-core refused the module: no version', at: NOW });
    const v = appCoreStatusView({ configDir: dir, version: 'v1', appCoreConfigDir: installedAppCore() });
    expect(v).toMatchObject({ state: 'failed', warn: true, detail: 'app-core refused the module: no version' });
    expect(v.line).toContain('registration failed');
    expect(v.line).toContain('no version');
    expect(v.line).toContain('machine cli register');
    expect(v.line).not.toContain('\n');
  });

  it('skipped under the temporary folder: names --force-register', () => {
    const dir = tmp();
    recordAppCoreStatus(dir, { outcome: 'skipped', stamp: 'v1', detail: 'the configuration folder is under the temporary folder', at: NOW });
    const v = appCoreStatusView({ configDir: dir, version: 'v1', appCoreConfigDir: installedAppCore() });
    expect(v.state).toBe('skipped');
    expect(v.line).toContain('--force-register');
  });

  it('a damaged record is a warning with the path, never a throw (status stays readable)', () => {
    const dir = tmp();
    writeFileSync(appCoreStatusFile(dir), 'garbage');
    const v = appCoreStatusView({ configDir: dir, version: 'v1', appCoreConfigDir: installedAppCore() });
    expect(v.state).toBe('unreadable');
    expect(v.warn).toBe(true);
    expect(v.line).toContain('app-core-registration.json');
    expect(existsSync(appCoreStatusFile(dir))).toBe(true);
  });
});
