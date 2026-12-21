import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findInstallable, IDLE_SSH_RATE_UNKNOWN, idleDecision, idleGapSeconds, idleSuspendInstalledCadenceSeconds, idleSuspendTimerUnit } from '@wadeck-app/machine-core';
import { build, CONFIG, DEFAULT_FACTS, DEFAULT_WORLD, disp, M, newRunDir, NOW, P6, priv, pts, rdp, registerGoldenHooks, ROWS, run, samplesPath, SKIPPED_ON_PURPOSE, ssh6, TOOLS, type World } from './idleSuspendGoldenSupport.js';

// GOLDEN TEST (idle-suspend.md): the generated shell script, run with `sh` on a fake root, must reach the SAME decision as `idleDecision`.
// The table of rows and the fake-root builder live in idleSuspendGoldenSupport.ts; the rows run in idleSuspendGoldenRows1..5.test.ts (one file each, so that vitest runs them in parallel workers). This file holds the tests that are not table rows.
// Needs a POSIX `sh` with GNU date/sed/grep/tail (any Linux, Git Bash on Windows): a missing one is an error, never a skip.

registerGoldenHooks();

describe.skipIf(SKIPPED_ON_PURPOSE)('idleSuspendScript on a fake root: the tests that are not table rows', () => {
  it('a state path that cannot be written (a folder) never suspends: it logs why and exits 1', () => {
    const dir = newRunDir();
    build(dir, { ...DEFAULT_WORLD, state: 'unreadable' });
    const r = spawnSync('sh', ['machine-idle-suspend.sh'], { cwd: dir, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^cannot write \/run\/machine-idle-suspend\/since: not suspending$/m);
    expect(existsSync(join(dir, 'suspended'))).toBe(false);
  });

  it('decision 113: a resume record that cannot be written (a folder) never suspends: it logs why and exits 1, before any check', () => {
    const dir = newRunDir();
    build(dir, { ...DEFAULT_WORLD, resume: 'unreadable', state: `${NOW - 40 * M} ${NOW - 60}` });
    const r = spawnSync('sh', ['machine-idle-suspend.sh'], { cwd: dir, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^cannot write \/run\/machine-idle-suspend\/resume: not suspending$/m);
    expect(r.stderr).toBe('');
    expect(existsSync(join(dir, 'suspended'))).toBe(false);
  });

  it('decision 113: the cadence is in the unit text AND in the script (the gap), from the same three options: the plan of the registry writes both', () => {
    const def = findInstallable('idle-suspend');
    if (def === undefined) {
      throw new Error('idle-suspend is not registered');
    }
    const facts = { platform: 'linux', userName: 'alice', systemctlPath: '/usr/bin/systemctl', sudoPath: '/usr/bin/sudo', configDir: CONFIG, tools: { date: TOOLS.date, ss: TOOLS.ss, systemdInhibit: TOOLS.systemdInhibit, logger: TOOLS.logger } };
    const table: Array<[number, number, number, number]> = [
      [9, 9, 9, 30],
      [30, 20, 20, 60],
      [10, 10, 10, 60],
      [31, 31, 31, 120],
      [60, 45, 40, 120],
      [9, 45, 45, 30],
    ];
    for (const [minutes, rdpMinutes, sshMinutes, cadence] of table) {
      const plan = def.plan({ ...facts, minutes, rdpMinutes, sshMinutes, wakeGraceMinutes: 7 });
      const timer = plan.files.find((f) => f.id === 'timer')?.content ?? '';
      const script = plan.files.find((f) => f.id === 'script')?.content ?? '';
      expect(idleSuspendInstalledCadenceSeconds(timer), `${minutes}/${rdpMinutes}/${sshMinutes}`).toBe(cadence);
      expect(timer).toBe(idleSuspendTimerUnit(cadence));
      expect(script).toContain(`\nGAP_SECONDS=${idleGapSeconds(cadence)}\n`);
      expect(script).toContain('\nWAKE_GRACE_MINUTES=7\n');
    }
  });

  it('a clock that cannot be read never suspends', () => {
    const dir = newRunDir();
    build(dir, { ...DEFAULT_WORLD, state: `${NOW - 3600} ${NOW - 100}` });
    writeFileSync(join(dir, 'fakeroot/usr/bin/date'), '#!/bin/sh\necho not-a-number\n', { mode: 0o755 });
    const r = spawnSync('sh', ['machine-idle-suspend.sh'], { cwd: dir, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/cannot read the clock/);
    expect(existsSync(join(dir, 'suspended'))).toBe(false);
  });

  it('decision 103: each display is read as its owner with its own DISPLAY and XAUTHORITY, with or without an RDP connection; xprintidle missing: nothing is run', () => {
    const run = (w: Required<World>): string => {
      const dir = newRunDir();
      build(dir, w);
      const r = spawnSync('sh', ['machine-idle-suspend.sh'], { cwd: dir, encoding: 'utf8' });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      return existsSync(join(dir, 'runuser.log')) ? readFileSync(join(dir, 'runuser.log'), 'utf8') : '';
    };
    const displays = [disp(7200000), disp(3600000, '11', 'bob')];
    expect(run({ ...DEFAULT_WORLD, ss: [rdp], displays })).toBe('alice :10 /home/alice/.Xauthority\nbob :11 /home/bob/.Xauthority\n');
    const both = 'alice :10 /home/alice/.Xauthority\nbob :11 /home/bob/.Xauthority\n';
    expect(run({ ...DEFAULT_WORLD, ss: [ssh6], displays })).toBe(both);
    expect(run({ ...DEFAULT_WORLD, ss: [], displays })).toBe(both);
    expect(run({ ...DEFAULT_WORLD, ss: [], displays, xprintidle: 'absent' })).toBe('');
  });

  it('decision 111: a connection seen for the first time blocks once, the next check measures its rate (the samples survive the not-idle verdict)', () => {
    const dir = newRunDir();
    build(dir, { ...DEFAULT_WORLD, ss: [ssh6], sshSamples: 'absent' });
    const first = run(dir);
    expect(first.status, first.stdout + first.stderr).toBe(0);
    expect(first.stdout.trim()).toBe(`not idle: ssh connection ${P6} rate unknown (${IDLE_SSH_RATE_UNKNOWN.first})`);
    expect(readFileSync(samplesPath(dir), 'utf8')).toBe(`[::ffff:10.0.0.1]:22 ${P6} ${NOW} 13000\n`);
    // Two minutes later 24000 more bytes (200 B/s): quiet, so not a reason any more; the timer was cleared by the first verdict and restarts.
    writeFileSync(join(dir, 'now'), `${NOW + 120}\n`);
    writeFileSync(join(dir, 'ss-ssh.out'), `0      0      [::ffff:10.0.0.1]:22   ${P6} users:(("sshd-session",pid=4010,fd=9),("sshd-session",pid=2010,fd=9))\n\tcubic bytes_sent:1 bytes_acked:36000 bytes_received:1000 segs_out:1\n`);
    const second = run(dir);
    expect(second.stdout.trim()).toBe(`idle 0/30 min (ssh connection ${P6} quiet: 200 B/s, under 2048)`);
    expect(existsSync(join(dir, 'suspended'))).toBe(false);
    expect(readFileSync(samplesPath(dir), 'utf8')).toBe(`[::ffff:10.0.0.1]:22 ${P6} ${NOW + 120} 37000\n`);
  });
  it('decision 111: the entries of connections that no longer exist are dropped from the samples file', () => {
    const dir = newRunDir();
    build(dir, { ...DEFAULT_WORLD, ss: [ssh6], sshSamplesExtra: `[::ffff:10.0.0.1]:22 [::ffff:10.0.0.99]:1 ${NOW - 120} 500\n` });
    expect(readFileSync(samplesPath(dir), 'utf8')).toContain('10.0.0.99');
    const r = run(dir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(readFileSync(samplesPath(dir), 'utf8')).toBe(`[::ffff:10.0.0.1]:22 ${P6} ${NOW} 13000\n`);
  });
  it('decision 111: without any ssh connection the samples file is removed', () => {
    const dir = newRunDir();
    build(dir, { ...DEFAULT_WORLD, ss: [], sshSamples: `[::ffff:10.0.0.1]:22 ${P6} ${NOW - 120} 1000\n` });
    expect(existsSync(samplesPath(dir))).toBe(true);
    expect(run(dir).status).toBe(0);
    expect(existsSync(samplesPath(dir))).toBe(false);
  });
  it('decision 111: a pts login does not store a sample (only notty connections are measured)', () => {
    const dir = newRunDir();
    build(dir, { ...DEFAULT_WORLD, ss: [ssh6], sshProcs: [priv(1), pts(1, 7200)], sshSamples: 'absent' });
    expect(run(dir).status).toBe(0);
    expect(readFileSync(samplesPath(dir), 'utf8')).toBe('');
  });

  it('the table covers every decision kind of idleDecision (suspend, wait, each not-idle reason, each restart)', () => {
    const reasons = new Set(
      ROWS.map((r) => idleDecision({ ...DEFAULT_FACTS, ...r.facts }, NOW, r.world?.minutes ?? 30, r.world?.rdpMinutes ?? 20, r.world?.sshMinutes ?? 20, r.world?.wakeGraceMinutes ?? 5).reason.replace(/\d+(\.\d+)?/g, '#')),
    );
    for (const needle of ['ssh session pts/# active (input # min ago, needs #)', '(ssh session pts/# idle for # min, needs #)', 'B/s, needs #)', 'rate unknown (first check of this connection', 'quiet: # B/s, under #)', 'ssh connected (cannot read the ssh state: cannot read the idle time of pts/# (stat /dev/pts/# failed))', 'cannot read the ssh state: no sshd login process', 'suspending: idle # min', 'idle #/# min', 'keep-awake requested', 'cannot read the keep-awake files', 'rdp connected', 'ssh connected', 'machine peer connected', 'cannot read the connections', 'machine request in the last # min', 'machine request on hold', 'rdp connected (input # min ago, needs #)', 'suspending: rdp connected but no input for # min (needs #)', 'confirming at the next check', 'not idle: input # min ago (needs #)', 'input idleness not checked: xprintidle is not installed', 'input idleness not checked: no user session found', 'rdp connected but no user session found', '(ignored display :#: no user session)', 'rdp connected (xprintidle is not installed: sudo apt install xprintidle)', 'rdp connected (input idle unreadable: xprintidle failed on :# as alice)','cannot read the machine audit log', 'wake grace (# min left)', 'resume detection off: cannot read /sys/power/suspend_stats/success (missing or unreadable)', 'resume detection off: /sys/power/suspend_stats/success does not hold a whole number', 'no check for more than # min', 'load # (limit #)', 'cannot read the load average', 'sleep inhibitor held', 'cannot list the sleep inhibitors', 'the clock went back', 'the state file is unreadable', 'no check for more than # min']) {
      expect([...reasons].some((x) => x.includes(needle)), needle).toBe(true);
    }
  });
});
