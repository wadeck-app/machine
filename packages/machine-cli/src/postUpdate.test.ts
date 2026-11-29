import { describe, expect, it } from 'vitest';
import { postUpdate, type PostUpdateDeps } from './postUpdate.js';

// T9: `machine cli post-update`, run by the NEW install after an update or a rollback. Fake orch and fake daemon: nothing real.

const NEW = '2026.11.14-592-bbbbbbbb';
const OLD = '2026.11.14-590-aaaaaaaa';

function make(over: { job?: boolean; daemon?: { version: string } | undefined; enableFails?: string; quitFails?: string } = {}) {
  const calls: string[] = [];
  const lines: string[] = [];
  const job = over.job ?? true;
  const daemon = 'daemon' in over ? over.daemon : { version: OLD };
  const deps: PostUpdateDeps = {
    newVersion: NEW,
    startup: {
      status: async () => {
        calls.push('status');
        return { exists: job };
      },
      enable: async () => {
        calls.push('enable');
        if (over.enableFails) throw new Error(over.enableFails);
        return { action: 'updated' };
      },
    },
    daemon: {
      version: async () => {
        calls.push('version');
        return daemon?.version;
      },
      quit: async () => {
        calls.push('quit');
        if (over.quitFails) throw new Error(over.quitFails);
      },
    },
    say: (line) => lines.push(line),
  };
  return { deps, calls, lines };
}

describe('post-update', () => {
  it('job absent: nothing is enabled and nothing is restarted', async () => {
    const t = make({ job: false });
    expect(await postUpdate(t.deps)).toEqual({ startup: 'absent', daemon: 'left-alone' });
    expect(t.calls).toEqual(['status']);
  });

  it('job absent: a daemon started by hand is never stopped (nobody would restart it), and a line tells how to restart it', async () => {
    const t = make({ job: false });
    await postUpdate(t.deps);
    expect(t.calls).not.toContain('quit');
    expect(t.lines.join('\n')).toMatch(/no startup job.*machine stop/s);
  });

  it('job present: startup enable runs, then an older daemon gets exactly one quit', async () => {
    const t = make();
    expect(await postUpdate(t.deps)).toEqual({ startup: 'enabled', daemon: 'restarted' });
    expect(t.calls).toEqual(['status', 'enable', 'version', 'quit']);
    expect(t.lines.join('\n')).toMatch(/\[ok\] startup job.*updated/);
    expect(t.lines.join('\n')).toMatch(new RegExp(`daemon v${OLD}.*restart`));
  });

  it('job present and the daemon already runs the new version (enable restarted it): no quit', async () => {
    const t = make({ daemon: { version: NEW } });
    expect(await postUpdate(t.deps)).toEqual({ startup: 'enabled', daemon: 'current' });
    expect(t.calls).toEqual(['status', 'enable', 'version']);
  });

  it('job present and no daemon running: nothing to restart', async () => {
    const t = make({ daemon: undefined });
    expect(await postUpdate(t.deps)).toEqual({ startup: 'enabled', daemon: 'not-running' });
    expect(t.calls).not.toContain('quit');
  });

  it('a failing startup enable is raised with the manual command, and the daemon is not touched', async () => {
    const t = make({ enableFails: 'orch refused' });
    await expect(postUpdate(t.deps)).rejects.toThrow(/orch refused.*machine startup enable/s);
    expect(t.calls).not.toContain('quit');
  });

  it('a failing quit is raised with the way to restart by hand', async () => {
    const t = make({ quitFails: 'timeout' });
    await expect(postUpdate(t.deps)).rejects.toThrow(/timeout.*machine stop/s);
  });
});

describe('post-update and the requests a restart would cut', () => {
  type Restart = Awaited<ReturnType<NonNullable<PostUpdateDeps['daemon']['restartForUpdate']>>>;
  function withActivity(over: { automatic: boolean; activity?: { holds: number; running: number } | Error; restart?: Restart | Error }) {
    const t = make();
    t.deps.automatic = over.automatic;
    t.deps.daemon.activity = async () => {
      t.calls.push('activity');
      if (over.activity instanceof Error) throw over.activity;
      return over.activity ?? { holds: 0, running: 0 };
    };
    t.deps.daemon.restartForUpdate = async (v) => {
      t.calls.push(`restartForUpdate ${v}`);
      if (over.restart instanceof Error) throw over.restart;
      return over.restart ?? { action: 'restart' };
    };
    return t;
  }

  it('automatic and idle: the daemon is asked to restart (not the plain quit), result restarted', async () => {
    const t = withActivity({ automatic: true });
    expect(await postUpdate(t.deps)).toEqual({ startup: 'enabled', daemon: 'restarted' });
    expect(t.calls).toEqual(['status', 'enable', 'version', `restartForUpdate ${NEW}`]);
  });

  it('automatic with held requests: the restart is deferred, said plainly, never an error, no quit', async () => {
    const t = withActivity({ automatic: true, restart: { action: 'deferred', holds: 2, running: 1, capMinutes: 70 } });
    expect(await postUpdate(t.deps)).toEqual({ startup: 'enabled', daemon: 'deferred' });
    expect(t.calls).not.toContain('quit');
    const out = t.lines.join('\n');
    expect(out).toMatch(/restart deferred/);
    expect(out).toMatch(/2 held request\(s\), 1 running command\(s\)/);
    expect(out).toMatch(/70 minutes/);
    expect(out).toMatch(new RegExp(`v${OLD}`));
    expect(out).not.toMatch(/\[fail\]/);
  });

  it('automatic and the daemon predates the deferral (unknown command): says so and restarts it now like before', async () => {
    const t = withActivity({ automatic: true, restart: new Error('Unknown command: restartForUpdate') });
    expect(await postUpdate(t.deps)).toEqual({ startup: 'enabled', daemon: 'restarted' });
    expect(t.calls).toContain('quit');
    expect(t.lines.join('\n')).toMatch(/\[warn\].*v2026\.11\.14-590-aaaaaaaa.*cannot defer.*restarted now/s);
  });

  it('automatic and the daemon fails for another reason: raised with the way to restart by hand, no quit', async () => {
    const t = withActivity({ automatic: true, restart: new Error('connection refused') });
    await expect(postUpdate(t.deps)).rejects.toThrow(/connection refused.*machine stop/s);
    expect(t.calls).not.toContain('quit');
  });

  it('manual with held requests: a loud warning names how many callers and commands are cut, then quits at once', async () => {
    const t = withActivity({ automatic: false, activity: { holds: 3, running: 1 } });
    expect(await postUpdate(t.deps)).toEqual({ startup: 'enabled', daemon: 'restarted' });
    expect(t.calls.slice(-2)).toEqual(['activity', 'quit']);
    expect(t.lines.join('\n')).toMatch(/\[warn\].*3 caller\(s\) waiting for approval.*connection ended.*1 running command\(s\).*killed/s);
  });

  it('manual and idle: no warning', async () => {
    const t = withActivity({ automatic: false });
    await postUpdate(t.deps);
    expect(t.lines.join('\n')).not.toMatch(/\[warn\]/);
    expect(t.calls).toContain('quit');
  });

  it('manual and the daemon cannot say what it holds (older build): warns that held requests may be cut, still quits', async () => {
    const t = withActivity({ automatic: false, activity: new Error('Unknown command: updateActivity') });
    await postUpdate(t.deps);
    expect(t.lines.join('\n')).toMatch(/\[warn\].*cannot tell whether the daemon.*holds requests/s);
    expect(t.calls).toContain('quit');
  });
});
