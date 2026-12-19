import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAEMON_LAUNCH_FILENAME, DaemonStartError, startDaemon, type ChildLike, type DaemonStartDeps } from './daemonStart.js';

// The Start button of the admin page (admin-ui.md, "Start the daemon"): the decision, the command and the wait, with spawn, files, clock and probe injected.

const DIR = '/cfg';
const PORT_FILE = join(DIR, 'daemon.port.json');
const LAUNCH_FILE = join(DIR, DAEMON_LAUNCH_FILENAME);
const NODE = '/usr/bin/node';
const BUNDLE = '/opt/machine.cjs';
const LAUNCH = JSON.stringify({ execPath: NODE, scriptPath: BUNDLE });

class FakeChild implements ChildLike {
  pid: number | undefined = 4242;
  unrefs = 0;
  private handlers: Record<string, Array<(...a: unknown[]) => void>> = {};
  once(event: 'error' | 'exit', cb: (...a: any[]) => void): void {
    (this.handlers[event] ??= []).push(cb);
  }
  unref(): void { this.unrefs += 1; }
  emit(event: string, ...a: unknown[]): void { for (const cb of this.handlers[event] ?? []) cb(...a); }
}

interface World {
  files: Record<string, string>;
  /** Ports that answer. */
  answering: Set<number>;
  child: FakeChild;
  spawned: Array<{ command: string; args: string[]; options: Record<string, unknown> }>;
  time: number;
  /** Runs at each sleep: lets a test make the daemon come up (or die) while the wait runs. */
  onSleep: (w: World) => void;
  spawnThrows?: Error;
  /** What `orch restart-job machine --json` does: an answer, or an error (ENOENT: orch is not installed). */
  orch: { code: number; stdout: string; stderr: string } | Error;
  orchCalls: string[][];
}

function world(files: Record<string, string> = {}): World {
  return { files: { [LAUNCH_FILE]: LAUNCH, [NODE]: '', [BUNDLE]: '', ...files }, answering: new Set(), child: new FakeChild(), spawned: [], time: 0, onSleep: () => undefined, orch: { code: 0, stdout: '{}', stderr: '' }, orchCalls: [] };
}

const direct = (d: DaemonStartDeps) => startDaemon(d, 'direct');
const viaOrch = (d: DaemonStartDeps) => startDaemon(d, 'orch');

function deps(w: World, extra: Partial<DaemonStartDeps> = {}): DaemonStartDeps {
  return {
    configDir: DIR,
    platform: 'linux',
    cwd: '/nowhere',
    execPath: '/app-core/node',
    readFile: (path) => w.files[path],
    exists: (path) => path in w.files,
    answers: async (port) => w.answering.has(port),
    spawn: (command, args, options) => {
      if (w.spawnThrows !== undefined) throw w.spawnThrows;
      w.spawned.push({ command, args, options });
      return w.child;
    },
    runOrch: async (args) => {
      w.orchCalls.push(args);
      if (w.orch instanceof Error) throw w.orch;
      return w.orch;
    },
    sleep: async (ms) => { w.time += ms; w.onSleep(w); },
    now: () => w.time,
    timeoutMs: 10_000,
    pollMs: 500,
    ...extra,
  };
}

const kindOf = async (p: Promise<unknown>): Promise<{ kind: string; status: number; message: string }> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof DaemonStartError) return { kind: e.kind, status: e.status, message: e.message };
    throw e;
  }
  throw new Error('expected startDaemon to refuse, it started');
};

describe('startDaemon: refusals before anything is spawned', () => {
  it('refuses when the daemon of the port file answers (it is already running), and names the pid', async () => {
    const w = world({ [PORT_FILE]: JSON.stringify({ pid: 777, port: 5000, peerPort: 5001 }) });
    w.answering.add(5000);
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'already-running', status: 409 });
    expect(r.message).toContain('pid 777');
    expect(w.spawned).toEqual([]);
  });

  it('refuses with the fix when no launch record exists and no bundle is found next to the working folder', async () => {
    const w = world();
    delete w.files[LAUNCH_FILE];
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'no-launch', status: 409 });
    expect(r.message).toContain(LAUNCH_FILE);
    expect(r.message).toContain('machine daemon');
    expect(w.spawned).toEqual([]);
  });

  it('refuses a launch record that is not valid, naming the file', async () => {
    const w = world({ [LAUNCH_FILE]: '{"execPath": 3}' });
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'no-launch', status: 409 });
    expect(r.message).toContain(LAUNCH_FILE);
  });

  it('refuses when the recorded bundle (or node) no longer exists, naming the missing file', async () => {
    const w = world();
    delete w.files[BUNDLE];
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'command-not-found', status: 409 });
    expect(r.message).toContain(BUNDLE);
    expect(w.spawned).toEqual([]);
  });
});

describe('startDaemon: starting', () => {
  it('a port file that names a dead or reused pid is stale: it spawns node, the bundle and `daemon --config-dir`, detached and hidden, and returns when the new daemon answers', async () => {
    const w = world({ [PORT_FILE]: JSON.stringify({ pid: 2576, port: 5000, peerPort: 5001 }) });
    // Nothing answers on the stale port; the new daemon (pid of the child) writes its file and answers after two polls.
    let polls = 0;
    w.onSleep = (x) => {
      polls += 1;
      if (polls === 2) {
        x.files[PORT_FILE] = JSON.stringify({ pid: 4242, port: 6000, peerPort: 6001 });
        x.answering.add(6000);
      }
    };
    const out = await direct(deps(w));
    expect(out).toEqual({ started: true, pid: 4242, port: 6000 });
    expect(w.spawned).toHaveLength(1);
    expect(w.spawned[0]).toEqual({ command: NODE, args: [BUNDLE, 'daemon', '--config-dir', DIR], options: { detached: true, stdio: 'ignore', windowsHide: true } });
    expect(w.child.unrefs).toBe(1);
  });

  it('does not take the old pid for the new daemon: a port file that still names the stale pid is not success even if its port answers', async () => {
    const w = world({ [PORT_FILE]: JSON.stringify({ pid: 2576, port: 5000, peerPort: 5001 }) });
    // The port of the stale file answers only AFTER the spawn (another process took it): the check before the spawn must not have refused, and the wait must not accept it.
    w.onSleep = (x) => { x.answering.add(5000); };
    const r = await kindOf(direct(deps(w)));
    expect(r.kind).toBe('timeout');
  });

  it('starts when there is no port file at all', async () => {
    const w = world();
    w.onSleep = (x) => {
      x.files[PORT_FILE] = JSON.stringify({ pid: 4242, port: 6000, peerPort: 6001 });
      x.answering.add(6000);
    };
    expect(await direct(deps(w))).toEqual({ started: true, pid: 4242, port: 6000 });
  });

  it('uses the node of the running process and dist/machine.cjs found from the working folder when no launch record exists (a dev checkout)', async () => {
    const w = world({ [join('/repo', 'dist', 'machine.cjs')]: '' });
    delete w.files[LAUNCH_FILE];
    w.onSleep = (x) => {
      x.files[PORT_FILE] = JSON.stringify({ pid: 4242, port: 6000, peerPort: 6001 });
      x.answering.add(6000);
    };
    w.files['/app-core/node'] = '';
    await direct(deps(w, { cwd: join('/repo', 'packages', 'app-module-machine') }));
    expect(w.spawned[0]!.command).toBe('/app-core/node');
    expect(w.spawned[0]!.args[0]).toBe(join('/repo', 'dist', 'machine.cjs'));
  });
});

describe('startDaemon: failures after the spawn', () => {
  it('a spawn that throws is a loud error naming the command and the cause', async () => {
    const w = world();
    w.spawnThrows = new Error('spawn EACCES');
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'spawn-failed', status: 502 });
    expect(r.message).toContain(NODE);
    expect(r.message).toContain('EACCES');
  });

  it('a child that reports an error event (command not found) is the same error', async () => {
    const w = world();
    w.onSleep = (x) => x.child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'spawn-failed', status: 502 });
    expect(r.message).toContain('ENOENT');
  });

  it('a daemon that exits before it answers names the exit code and says to run it in a terminal to see why', async () => {
    const w = world();
    w.onSleep = (x) => x.child.emit('exit', 1, null);
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'exited', status: 502 });
    expect(r.message).toContain('code 1');
    expect(r.message).toContain('machine daemon');
  });

  it('a daemon that never answers times out after the limit, says it may still be starting, and names the fix', async () => {
    const w = world();
    const r = await kindOf(direct(deps(w, { timeoutMs: 2_000 })));
    expect(r).toMatchObject({ kind: 'timeout', status: 504 });
    expect(r.message).toContain('2 s');
    expect(r.message).toContain('machine daemon');
    expect(w.time).toBeGreaterThanOrEqual(2_000);
    expect(w.time).toBeLessThan(3_000);
    // The child is left running (it may just be slow): detached and unref'd, never killed here.
    expect(w.child.unrefs).toBe(1);
  });
});

describe('startDaemon via orch (the supervised way)', () => {
  const up = (x: World) => {
    x.files[PORT_FILE] = JSON.stringify({ pid: 9001, port: 6000, peerPort: 6001 });
    x.answering.add(6000);
  };

  it('asks orch with `restart-job machine --json` (never trigger), spawns nothing itself, and returns when the daemon answers', async () => {
    const w = world();
    w.onSleep = up;
    expect(await viaOrch(deps(w))).toEqual({ started: true, pid: 9001, port: 6000, via: 'orch' });
    expect(w.orchCalls).toEqual([['restart-job', 'machine', '--json']]);
    expect(w.spawned).toEqual([]);
  });

  it('refuses without asking orch when the daemon already answers', async () => {
    const w = world({ [PORT_FILE]: JSON.stringify({ pid: 777, port: 5000, peerPort: 5001 }) });
    w.answering.add(5000);
    expect(await kindOf(viaOrch(deps(w)))).toMatchObject({ kind: 'already-running', status: 409 });
    expect(w.orchCalls).toEqual([]);
  });

  it('orch not installed: a loud error naming the cause and BOTH ways out, and no direct spawn behind its back', async () => {
    const w = world();
    w.orch = Object.assign(new Error('spawn orch ENOENT'), { code: 'ENOENT' });
    const r = await kindOf(viaOrch(deps(w)));
    expect(r).toMatchObject({ kind: 'orch-missing', status: 409 });
    expect(r.message).toContain('orch');
    expect(r.message).toContain('Start without orch');
    expect(w.spawned).toEqual([]);
  });

  // The real case: the pid in <orch config>/runs/machine/<stamp>/owner.json was reused by an unrelated process, orch believes a run is still alive and refuses.
  it('orch refuses because of a reused pid: its own text is in the error, with the fix, and nothing is spawned', async () => {
    const refusal = 'a run of machine is followed by another daemon (runs/machine/2026-12-19T09-00-00/owner.json): pid 2576 is alive';
    const w = world();
    w.orch = { code: 1, stdout: JSON.stringify({ ok: false, reason: refusal }), stderr: '' };
    const r = await kindOf(viaOrch(deps(w)));
    expect(r).toMatchObject({ kind: 'orch-refused', status: 409 });
    expect(r.message).toContain(refusal);
    expect(r.message).toContain('Start without orch');
    expect(w.spawned).toEqual([]);
  });

  it('orch refuses with plain text on stderr: that text is shown', async () => {
    const w = world();
    w.orch = { code: 2, stdout: '', stderr: 'the orch daemon is not running' };
    const r = await kindOf(viaOrch(deps(w)));
    expect(r).toMatchObject({ kind: 'orch-refused' });
    expect(r.message).toContain('the orch daemon is not running');
  });

  it('orch accepts but no daemon answers within the limit: a timeout that names orch logs', async () => {
    const w = world();
    const r = await kindOf(viaOrch(deps(w, { timeoutMs: 2_000 })));
    expect(r).toMatchObject({ kind: 'timeout', status: 504 });
    expect(r.message).toContain('orch logs');
    expect(w.spawned).toEqual([]);
  });

  it('orch cannot be run for another reason: a loud error with that reason', async () => {
    const w = world();
    w.orch = new Error('EPERM');
    const r = await kindOf(viaOrch(deps(w)));
    expect(r).toMatchObject({ kind: 'orch-failed', status: 502 });
    expect(r.message).toContain('EPERM');
  });
});
