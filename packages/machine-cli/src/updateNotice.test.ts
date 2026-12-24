import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPLYING_STALE_MS, blockedUpdateNotice, isPidAlive, updateNotice } from './updateNotice.js';

// Port of orch's update-notice tests. update-state.json can hold 'applying' (journaled before npm runs): an interrupted
// install must say so instead of being dropped in silence.

const NOW = 1_800_000_000_000;
const alive = () => true;
const dead = () => false;

describe('terminal states', () => {
  it('success', () => {
    expect(updateNotice({ status: 'success', targetVersion: '2026.1.1-001-aaaaaaaa', timestamp: NOW }, { now: NOW, isAlive: alive })?.text).toBe('Updated to v2026.1.1-001-aaaaaaaa');
  });
  it('rolled-back', () => {
    expect(updateNotice({ status: 'rolled-back', previousVersion: '1.0.0', timestamp: NOW }, { now: NOW, isAlive: alive })?.text).toBe('Rollback to v1.0.0');
  });
  it('failed carries the reason, which can be a manual fix command', () => {
    const n = updateNotice({ status: 'failed', error: 'Fix manually: npm install -g x@1', timestamp: NOW }, { now: NOW, isAlive: alive });
    expect(n).toEqual({ level: 'warn', text: 'Update failed (Fix manually: npm install -g x@1)' });
  });
  it('states that are not news are silent', () => {
    expect(updateNotice({ status: 'update-available', timestamp: NOW }, { now: NOW, isAlive: alive })).toBeNull();
    expect(updateNotice(null, { now: NOW, isAlive: alive })).toBeNull();
  });
});

describe('applying', () => {
  const applying = { status: 'applying', pid: 4242, previousVersion: '2026.1.1-001-aaaaaaaa', targetVersion: '2026.2.2-002-bbbbbbbb', timestamp: NOW - 5_000 };

  it('with a live updater it is in progress, not a failure', () => {
    const n = updateNotice(applying, { now: NOW, isAlive: alive });
    expect(n?.level).toBe('info');
    expect(n?.text).toMatch(/update to v2026\.2\.2-002-bbbbbbbb is in progress \(pid 4242\)/);
  });

  it('with a dead updater it is an interrupted install, says how it is repaired and the machine commands', () => {
    const n = updateNotice(applying, { now: NOW, isAlive: dead });
    expect(n?.level).toBe('warn');
    expect(n?.text).toMatch(/interrupted/);
    expect(n?.text).toMatch(/v2026\.2\.2-002-bbbbbbbb/);
    expect(n?.text).toMatch(/machine cli update/);
    expect(n?.text).toMatch(/npm install -g @wadeck-app\/machine-cli@latest/);
  });

  it('a live pid on a record older than the staleness window is a recycled pid: interrupted', () => {
    expect(updateNotice({ ...applying, timestamp: NOW - APPLYING_STALE_MS - 1 }, { now: NOW, isAlive: alive })?.text).toMatch(/interrupted/);
  });

  it('a dead updater whose npm is still running says the repair waits for it', () => {
    const n = updateNotice({ ...applying, npmPid: 777, npmStartedAt: NOW - 3_000 }, { now: NOW, isAlive: (pid) => pid === 777 });
    expect(n?.text).toMatch(/npm \(pid 777\) is still running/);
    expect(n?.text).toMatch(/waits for it/);
  });

  it('a dead updater whose npm is gone does not mention npm', () => {
    expect(updateNotice({ ...applying, npmPid: 777 }, { now: NOW, isAlive: dead })?.text).not.toMatch(/pid 777/);
  });

  it('a record without a pid cannot be called in progress', () => {
    const { pid: _pid, ...noPid } = applying;
    expect(updateNotice(noPid, { now: NOW, isAlive: alive })?.text).toMatch(/interrupted/);
  });

  it('missing versions are shown as unknown rather than "undefined"', () => {
    expect(updateNotice({ status: 'applying', pid: 1, timestamp: NOW }, { now: NOW, isAlive: alive })?.text).not.toMatch(/undefined/);
  });
});

describe('isPidAlive', () => {
  it('the current process is alive, a huge pid is not', () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(2 ** 31 - 2)).toBe(false);
  });
});

// shared-cli before 054 deleted update-state.json when it showed its notice, which broke `cli rollback` after an update. The notice of machine is read-only:
// the state file written by the updater must survive every command that prints it.
describe('printing the notice never deletes update-state.json', () => {
  it('keeps the state file and the version in it across repeated notices, after an update and after a rollback record', async () => {
    const { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { printUpdateNotice } = await import('./cliMeta.js');
    const dir = mkdtempSync(join(tmpdir(), 'machine-notice-'));
    try {
      const file = join(dir, 'update-state.json');
      const release = '2026.12.6-298-b6f0da4b';
      for (const state of [
        { status: 'success', previousVersion: '2026.12.6-297-59862b38', targetVersion: release, timestamp: NOW },
        { status: 'rolled-back', previousVersion: '2026.12.6-297-59862b38', timestamp: NOW },
      ]) {
        writeFileSync(file, JSON.stringify(state));
        const out: string[] = [];
        printUpdateNotice(dir, release, (t) => out.push(t));
        printUpdateNotice(dir, release, (t) => out.push(t));
        expect(existsSync(file), `update-state.json must survive the notice of status ${state.status}`).toBe(true);
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(state);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// MACH-247: an update that failed and is waiting for its retry is never silent.
describe('blockedUpdateNotice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blocked-notice-'));
  const write = (rec: unknown): void => writeFileSync(join(dir, 'update-blocked.json'), JSON.stringify(rec));
  const MIN = 60_000;

  it('is null without a record', () => {
    expect(blockedUpdateNotice(join(dir, 'nothing-here'), '2026.12.24-565', 0)).toBeNull();
  });

  it('is a warning with the cause, the next retry and the one command', () => {
    write({ version: '2026.12.24-566', error: 'failed (staged health test timed out)', timestamp: 0, attempts: 1, retryable: true });
    const n = blockedUpdateNotice(dir, '2026.12.24-565', 10 * MIN);
    expect(n?.level).toBe('warn');
    expect(n?.text).toContain('2026.12.24-566');
    expect(n?.text).toContain('staged health test timed out');
    expect(n?.text).toContain('retry in 20 min');
    expect(n?.text).toContain('machine cli update');
  });

  it('says plainly that there is no automatic retry for a rollback', () => {
    write({ version: '2026.12.24-566', error: 'was rolled back (x)', timestamp: 0, retryable: false });
    expect(blockedUpdateNotice(dir, '2026.12.24-565', 0)?.text).toMatch(/not retried automatically.*machine cli update/s);
  });

  it('is null once this version (or a newer one) runs', () => {
    write({ version: '2026.12.24-566', error: 'failed (x)', timestamp: 0, attempts: 1, retryable: true });
    expect(blockedUpdateNotice(dir, '2026.12.24-566', 0)).toBeNull();
  });

  it('says so, instead of nothing, when the record cannot be read', () => {
    writeFileSync(join(dir, 'update-blocked.json'), '{not json');
    expect(blockedUpdateNotice(dir, '2026.12.24-565', 0)?.level).toBe('warn');
  });
});
