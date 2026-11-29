import { describe, expect, it } from 'vitest';
import { createRestartGate, RESTART_DEFER_CAP_MS, RESTART_RECHECK_MS } from './restartGate.js';

// The automatic update must not cut a held request or a running remote command: the daemon defers its own restart (hold-for-approval.md, "Restart").

function make(initial = { holds: 0, running: 0 }) {
  const activity = { ...initial };
  const lines: string[] = [];
  let quits = 0;
  let clock = 1_000_000;
  let tick: (() => void) | undefined;
  let stopped = 0;
  const gate = createRestartGate({
    activity: () => ({ ...activity }),
    quit: () => (quits += 1),
    now: () => clock,
    log: (l) => lines.push(l),
    timer: (fn, ms) => {
      expect(ms).toBe(RESTART_RECHECK_MS);
      tick = fn;
      return { stop: () => (stopped += 1) };
    },
  });
  return { gate, activity, lines, quits: () => quits, advance: (ms: number) => (clock += ms), tick: () => tick?.(), hasTimer: () => tick !== undefined, stopped: () => stopped };
}

describe('restart gate', () => {
  it('idle: restarts at once and says so', () => {
    const t = make();
    expect(t.gate.request('2026.11.29-1-aaaaaaaa')).toEqual({ action: 'restart' });
    expect(t.quits()).toBe(1);
    expect(t.lines.join('\n')).toMatch(/update 2026\.11\.29-1-aaaaaaaa installed, restarting now/);
    expect(t.hasTimer()).toBe(false);
  });

  it('a held request defers the restart, names the counts and the cap', () => {
    const t = make({ holds: 2, running: 1 });
    expect(t.gate.request('V')).toEqual({ action: 'deferred', holds: 2, running: 1, capMinutes: 70 });
    expect(t.quits()).toBe(0);
    expect(t.lines.join('\n')).toMatch(/update V installed, restart deferred: 2 held request\(s\), 1 running command\(s\)/);
    expect(t.lines.join('\n')).toMatch(/70 minutes/);
  });

  it('restarts at the first recheck after the last hold and command ended, and logs it', () => {
    const t = make({ holds: 1, running: 0 });
    t.gate.request('V');
    t.advance(RESTART_RECHECK_MS);
    t.tick();
    expect(t.quits()).toBe(0);
    t.activity.holds = 0;
    t.advance(RESTART_RECHECK_MS);
    t.tick();
    expect(t.quits()).toBe(1);
    expect(t.lines.join('\n')).toMatch(/restarting now: no held request and no running command left/);
    expect(t.stopped()).toBe(1);
  });

  it('a stuck hold cannot block the update for ever: restart at the cap, logged as an ERROR with the counts', () => {
    const t = make({ holds: 1, running: 1 });
    t.gate.request('V');
    t.advance(RESTART_DEFER_CAP_MS - 1);
    t.tick();
    expect(t.quits()).toBe(0);
    t.advance(1);
    t.tick();
    expect(t.quits()).toBe(1);
    expect(t.lines.join('\n')).toMatch(/ERROR update V: restart deferred for 70 minutes, restarting now with 1 held request\(s\) and 1 running command\(s\) that are cut/);
  });

  it('a second request while deferred keeps the first deadline and starts no second timer', () => {
    const t = make({ holds: 1, running: 0 });
    t.gate.request('V1');
    t.advance(60 * 60_000);
    expect(t.gate.request('V2')).toMatchObject({ action: 'deferred', capMinutes: 10 });
    t.advance(10 * 60_000);
    t.tick();
    expect(t.quits()).toBe(1);
  });

  it('quits once even when ticks continue', () => {
    const t = make({ holds: 1, running: 0 });
    t.gate.request('V');
    t.activity.holds = 0;
    t.tick();
    t.tick();
    expect(t.quits()).toBe(1);
  });
});
