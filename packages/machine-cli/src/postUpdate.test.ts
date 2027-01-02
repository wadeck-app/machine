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
        if (over.enableFails) {
          throw new Error(over.enableFails);
        }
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
        if (over.quitFails) {
          throw new Error(over.quitFails);
        }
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
    expect(t.calls).toEqual(['status', 'version']);
  });

  it('job absent: a daemon on an older version is never stopped (nobody would restart it), and a WARNING says what still runs and what to run', async () => {
    const t = make({ job: false });
    await postUpdate(t.deps);
    expect(t.calls).not.toContain('quit');
    expect(t.lines.join('\n')).toMatch(new RegExp(`^\\[warn\\] no startup job.*v${OLD}.*v${NEW}.*machine stop`, 's'));
  });

  it('orch not found: never claims there is no startup job, warns with the command to run', async () => {
    const t = make();
    t.deps.startup.status = async () => ({ exists: false, orchMissing: true });
    expect(await postUpdate(t.deps)).toEqual({ startup: 'absent', daemon: 'left-alone' });
    const out = t.lines.join('\n');
    expect(out).toMatch(new RegExp(`^\\[warn\\] orch was not found.*v${OLD}.*orch restart-job machine.*machine stop`, 's'));
    expect(out).not.toMatch(/no startup job:/);
    expect(t.calls).not.toContain('quit');
  });

  it.each([
    ['no daemon running', undefined],
    ['a daemon already on the new version', { version: NEW }],
  ])('job absent and %s: nothing to warn about', async (_name, daemon) => {
    const t = make({ job: false, daemon });
    await postUpdate(t.deps);
    expect(t.lines.join('\n')).toMatch(/^\[ok\] no startup job/);
  });

  it('job absent and the daemon cannot be asked: warns with the cause', async () => {
    const t = make({ job: false });
    t.deps.daemon.version = async () => {
      throw new Error('HTTP 404');
    };
    await postUpdate(t.deps);
    expect(t.lines.join('\n')).toMatch(/^\[warn\].*HTTP 404.*machine stop/s);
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
      if (over.activity instanceof Error) {
        throw over.activity;
      }
      return over.activity ?? { holds: 0, running: 0 };
    };
    t.deps.daemon.restartForUpdate = async (v) => {
      t.calls.push(`restartForUpdate ${v}`);
      if (over.restart instanceof Error) {
        throw over.restart;
      }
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

describe('post-update migrating a job registered by an older release (launcher to node form)', () => {
  type Restart = Awaited<ReturnType<NonNullable<PostUpdateDeps['daemon']['restartForUpdate']>>>;
  function migrate(over: { form: string; automatic: boolean; activity?: { holds: number; running: number }; restart?: Restart }) {
    const calls: string[] = [];
    const lines: string[] = [];
    const enableArgs: unknown[] = [];
    const deps: PostUpdateDeps = {
      newVersion: NEW,
      automatic: over.automatic,
      startup: {
        status: async () => {
          calls.push('status');
          return { exists: true, registeredForm: over.form };
        },
        enable: async (opts) => {
          calls.push('enable');
          enableArgs.push(opts);
          return { action: 'updated' };
        },
      },
      daemon: {
        version: async () => {
          calls.push('version');
          return OLD;
        },
        quit: async () => {
          calls.push('quit');
        },
        activity: async () => {
          calls.push('activity');
          return over.activity ?? { holds: 0, running: 0 };
        },
        restartForUpdate: async (v) => {
          calls.push(`restartForUpdate ${v}`);
          return over.restart ?? { action: 'restart' };
        },
      },
      say: (l) => lines.push(l),
    };
    return { deps, calls, lines, enableArgs };
  }

  it('automatic, legacy job: enable is asked NOT to restart the daemon, and the daemon is never cut here', async () => {
    const t = migrate({ form: 'legacy-launcher', automatic: true });
    await postUpdate(t.deps);
    expect(t.enableArgs).toEqual([{ restartIfChanged: false }]);
    expect(t.calls).not.toContain('quit');
    expect(t.lines.join('\n')).toMatch(/migrated.*launcher.*node/);
  });

  it('automatic, legacy job, busy daemon: the restart is deferred by the daemon and nothing is cut', async () => {
    const t = migrate({ form: 'legacy-launcher-wrapper', automatic: true, restart: { action: 'deferred', holds: 2, running: 0, capMinutes: 70 } });
    expect(await postUpdate(t.deps)).toEqual({ startup: 'enabled', daemon: 'deferred' });
    expect(t.enableArgs).toEqual([{ restartIfChanged: false }]);
    expect(t.calls).toEqual(['status', 'enable', 'version', `restartForUpdate ${NEW}`]);
  });

  it('automatic, node job: enable does not restart either (the gate decides, decision 122)', async () => {
    const t = migrate({ form: 'node', automatic: true });
    await postUpdate(t.deps);
    expect(t.enableArgs).toEqual([{ restartIfChanged: false }]);
    expect(t.lines.join('\n')).not.toMatch(/migrated/);
  });

  it('manual, legacy job: a warning names what the migration restart cuts BEFORE enable restarts the daemon, enable keeps its restart', async () => {
    const t = migrate({ form: 'legacy-launcher', automatic: false, activity: { holds: 2, running: 1 } });
    await postUpdate(t.deps);
    expect(t.calls.indexOf('activity')).toBeLessThan(t.calls.indexOf('enable'));
    expect(t.enableArgs).toEqual([{ restartIfChanged: true }]);
    expect(t.lines.join('\n')).toMatch(/\[warn\].*2 caller\(s\) waiting for approval.*1 running command\(s\)/s);
    expect(t.lines.join('\n')).toMatch(/\[warn\].*migrat.*restart/s);
  });

  it('manual, node job: restarts as before, no migration warning', async () => {
    const t = migrate({ form: 'node', automatic: false });
    await postUpdate(t.deps);
    expect(t.enableArgs).toEqual([{ restartIfChanged: true }]);
    expect(t.lines.join('\n')).not.toMatch(/migrat/);
  });
});

describe('post-update, manual, legacy job: nothing about the restart is left silent (review L7, M3)', () => {
  function legacy(over: { version: () => Promise<string | undefined>; withActivity: boolean }) {
    const calls: string[] = [];
    const lines: string[] = [];
    const deps: PostUpdateDeps = {
      newVersion: NEW,
      automatic: false,
      startup: {
        status: async () => ({ exists: true, registeredForm: 'legacy-launcher' }),
        enable: async () => {
          calls.push('enable');
          return { action: 'updated' };
        },
      },
      daemon: {
        version: over.version,
        quit: async () => {
          calls.push('quit');
        },
        ...(over.withActivity ? { activity: async () => ({ holds: 0, running: 0 }) } : {}),
      },
      say: (l) => lines.push(l),
    };
    return { deps, calls, lines };
  }

  it('a daemon that cannot be queried is reported with its cause before enable, and enable still runs', async () => {
    let n = 0;
    const t = legacy({
      version: async () => {
        if (n++ === 0) {
          throw new Error('ECONNREFUSED 127.0.0.1:5999');
        }
        return undefined;
      },
      withActivity: true,
    });
    await postUpdate(t.deps);
    const text = t.lines.join('\n');
    expect(text).toMatch(/\[warn\].*cannot ask the daemon.*ECONNREFUSED 127\.0\.0\.1:5999/s);
    expect(text).toMatch(/restart/);
    expect(t.calls[0]).toBe('enable');
  });

  it('a daemon whose activity cannot be asked (no way to ask in this build) is said, not silent', async () => {
    const t = legacy({ version: async () => OLD, withActivity: false });
    await postUpdate(t.deps);
    expect(t.lines.join('\n')).toMatch(/\[warn\].*cannot tell whether the daemon.*holds requests/s);
  });
});
