import { describe, expect, it } from 'vitest';
import { checkDaemonVersion, daemonVersionLines } from './daemonVersionCheck.js';

// Does the RUNNING daemon execute the installed version? A supervised daemon can keep old code after an update, an unsupervised one exits.

const INSTALLED = '2026.12.19-700-aaaaaaaa';
const OLD = '2026.12.01-600-bbbbbbbb';

describe('checkDaemonVersion', () => {
  it('the daemon answers the installed version: current', async () => {
    expect(await checkDaemonVersion({ installed: INSTALLED, daemonVersion: async () => INSTALLED })).toEqual({ state: 'current', installed: INSTALLED, running: INSTALLED });
  });

  it('the daemon answers another version: differs, both versions kept', async () => {
    expect(await checkDaemonVersion({ installed: INSTALLED, daemonVersion: async () => OLD })).toEqual({ state: 'differs', installed: INSTALLED, running: OLD });
  });

  it('no daemon (and none expected): not-running', async () => {
    expect(await checkDaemonVersion({ installed: INSTALLED, daemonVersion: async () => undefined })).toEqual({ state: 'not-running', installed: INSTALLED });
  });

  it('the port file says it runs but it does not answer: unknown, with the cause', async () => {
    const r = await checkDaemonVersion({ installed: INSTALLED, expectRunning: true, daemonVersion: async () => undefined });
    expect(r).toMatchObject({ state: 'unknown', installed: INSTALLED });
    expect(r.state === 'unknown' && r.reason).toMatch(/did not answer/);
  });

  it('the query throws (older daemon, closed port): unknown, the error is the reason, never swallowed', async () => {
    const r = await checkDaemonVersion({
      installed: INSTALLED,
      daemonVersion: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    expect(r).toEqual({ state: 'unknown', installed: INSTALLED, reason: 'ECONNREFUSED' });
  });

  it('an empty answer is not a version: unknown', async () => {
    const r = await checkDaemonVersion({ installed: INSTALLED, daemonVersion: async () => '' });
    expect(r.state).toBe('unknown');
  });
});

describe('daemonVersionLines', () => {
  it('current: one info line, no warning', () => {
    expect(daemonVersionLines({ state: 'current', installed: INSTALLED, running: INSTALLED })).toEqual([`daemon version: ${INSTALLED} (same as installed)`]);
  });

  it('differs: warns, names both versions and the fixes', () => {
    const lines = daemonVersionLines({ state: 'differs', installed: INSTALLED, running: OLD });
    const text = lines.join('\n');
    expect(text).toMatch(/^\[warn\]/);
    expect(text).toContain(OLD);
    expect(text).toContain(INSTALLED);
    expect(text).toContain('machine cli post-update');
    expect(text).toContain('orch restart-job machine');
    expect(text).toContain('machine daemon');
  });

  it('unknown: warns that the daemon may run old code, with the reason and the fix', () => {
    const text = daemonVersionLines({ state: 'unknown', installed: INSTALLED, reason: 'ECONNREFUSED' }).join('\n');
    expect(text).toMatch(/^\[warn\]/);
    expect(text).toContain('ECONNREFUSED');
    expect(text).toContain(INSTALLED);
    expect(text).toContain('machine cli post-update');
  });

  it('not-running: an info line saying which version the next start uses', () => {
    expect(daemonVersionLines({ state: 'not-running', installed: INSTALLED })).toEqual([`daemon: not running (the next start runs ${INSTALLED})`]);
  });
});
