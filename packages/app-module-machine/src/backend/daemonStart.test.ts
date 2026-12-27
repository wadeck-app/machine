import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DaemonStartError, startDaemon, type ChildLike, type DaemonStartDeps } from './daemonStart.js';
import { getErrorMessage } from '@wadeck-app/machine-core';

// The Start button of the admin page (admin-ui.md, "Start the daemon"): the decision, the command and the wait, with spawn, files, clock and probes injected.
// `machine` is a global CLI started BY NAME; on Windows it is a shim that starts the real daemon as a child, so the pid of the spawned process is never the daemon's.

const DIR = '/cfg';
const DEFAULT_DIR = '/home/u/.config/machine';
const PORT_FILE = join(DIR, 'daemon.port.json');
const STALE = JSON.stringify({ pid: 2576, port: 5000, peerPort: 5001 });
const NEW = JSON.stringify({ pid: 31337, port: 6000, peerPort: 6001 });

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
  /** Pids that are alive. */
  alive: Set<number>;
  child: FakeChild;
  spawned: Array<{ command: string; args: string[]; options: Record<string, unknown> }>;
  time: number;
  /** Runs at each sleep: lets a test make the daemon come up (or die) while the wait runs. */
  onSleep: (w: World) => void;
  spawnThrows?: Error;
  /** Where `machine` is on the PATH (undefined: not found). */
  machine: string | undefined;
  /** What `orch restart-job machine --json` does: an answer, or an error (ENOENT: orch is not installed). */
  orch: { code: number; stdout: string; stderr: string } | Error;
  orchCalls: string[][];
}

function world(files: Record<string, string> = {}): World {
  return { files, answering: new Set(), alive: new Set([2576]), child: new FakeChild(), spawned: [], time: 0, onSleep: () => undefined, machine: '/usr/bin/machine', orch: { code: 0, stdout: '{}', stderr: '' }, orchCalls: [] };
}

const direct = (d: DaemonStartDeps) => startDaemon(d, 'direct');
const viaOrch = (d: DaemonStartDeps) => startDaemon(d, 'orch');

function deps(w: World, extra: Partial<DaemonStartDeps> = {}): DaemonStartDeps {
  return {
    configDir: DEFAULT_DIR,
    defaultConfigDir: DEFAULT_DIR,
    platform: 'linux',
    pathText: '/usr/bin:/bin',
    readFile: (path) => w.files[path],
    findMachine: () => w.machine,
    isAlive: (pid) => w.alive.has(pid),
    answers: async (port) => w.answering.has(port),
    spawn: (command, args, options) => {
      if (w.spawnThrows !== undefined) {
        throw w.spawnThrows;
      }
      w.spawned.push({ command, args, options });
      return w.child;
    },
    runOrch: async (args) => {
      w.orchCalls.push(args);
      if (w.orch instanceof Error) {
        throw w.orch;
      }
      return w.orch;
    },
    sleep: async (ms) => { w.time += ms; w.onSleep(w); },
    now: () => w.time,
    timeoutMs: 10_000,
    pollMs: 500,
    ...extra,
  };
}

/** The daemon comes up: its own file (a pid that is not the spawned one) and its port answers. */
const up = (x: World) => {
  x.files[join(DEFAULT_DIR, 'daemon.port.json')] = NEW;
  x.alive.add(31337);
  x.answering.add(6000);
};

const kindOf = async (p: Promise<unknown>): Promise<{ kind: string; status: number; message: string }> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof DaemonStartError) {
      return { kind: e.kind, status: e.status, message: getErrorMessage(e) };
    }
    throw e;
  }
  throw new Error('expected startDaemon to refuse, it started');
};

describe('startDaemon: refusals before anything is spawned', () => {
  it('refuses when the daemon of the port file answers, and names its pid and port', async () => {
    const w = world({ [join(DEFAULT_DIR, 'daemon.port.json')]: STALE });
    w.answering.add(5000);
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'already-running', status: 409 });
    expect(r.message).toContain('2576');
    expect(r.message).toContain('5000');
    expect(w.spawned).toEqual([]);
  });

  it('a live pid alone is not a running daemon (a reused pid): it starts', async () => {
    const w = world({ [join(DEFAULT_DIR, 'daemon.port.json')]: STALE });
    w.onSleep = up;
    expect(await direct(deps(w))).toMatchObject({ started: true, pid: 31337 });
  });

  it('`machine` not on the PATH: names the PATH it looked in and the fix, spawns nothing', async () => {
    const w = world();
    w.machine = undefined;
    const r = await kindOf(direct(deps(w, { pathText: '/opt/odd:/bin' })));
    expect(r).toMatchObject({ kind: 'machine-not-found', status: 409 });
    expect(r.message).toContain('/opt/odd:/bin');
    expect(r.message).toContain('npm i -g @wadeck-app/machine-cli');
    expect(w.spawned).toEqual([]);
  });

  it('on Windows a config dir with a cmd.exe metacharacter is refused (it would be read as a command), spawns nothing', async () => {
    const w = world();
    const r = await kindOf(direct(deps(w, { platform: 'win32', configDir: 'C:\\a&b', defaultConfigDir: 'C:\\x' })));
    expect(r).toMatchObject({ kind: 'bad-config-dir', status: 409 });
    expect(r.message).toContain('C:\\a&b');
    expect(w.spawned).toEqual([]);
  });
});

describe('startDaemon: starting', () => {
  it('spawns `machine daemon` by name, detached, hidden, stdio ignored and unref, with no --config-dir for the default one', async () => {
    const w = world();
    w.onSleep = up;
    const out = await direct(deps(w));
    expect(out).toEqual({ started: true, pid: 31337, port: 6000 });
    expect(w.spawned).toEqual([{ command: 'machine', args: ['daemon'], options: { detached: true, stdio: 'ignore', windowsHide: true } }]);
    expect(w.child.unrefs).toBe(1);
  });

  it('adds --config-dir only when the module runs on another folder than the default', async () => {
    const w = world();
    w.onSleep = (x) => { x.files[join(DIR, 'daemon.port.json')] = NEW; x.alive.add(31337); x.answering.add(6000); };
    await direct(deps(w, { configDir: DIR }));
    expect(w.spawned[0]!.args).toEqual(['daemon', '--config-dir', DIR]);
  });

  it('on Windows `machine` is a .cmd shim: it goes through cmd.exe, still by name', async () => {
    const w = world();
    w.onSleep = (x) => { x.files[join(DIR, 'daemon.port.json')] = NEW; x.alive.add(31337); x.answering.add(6000); };
    await direct(deps(w, { platform: 'win32', configDir: DIR }));
    expect(w.spawned[0]).toMatchObject({ command: 'cmd.exe', args: ['/d', '/c', 'machine', 'daemon', '--config-dir', DIR] });
  });

  it('the daemon pid is not the spawned pid (the shim starts it as a child): success is a NEW live pid that answers', async () => {
    const w = world({ [join(DEFAULT_DIR, 'daemon.port.json')]: STALE });
    w.onSleep = up;
    const out = await direct(deps(w));
    expect(w.child.pid).toBe(4242);
    expect(out.pid).toBe(31337);
  });

  it('the stale pid is alive and its port answers only AFTER the spawn (another process took it): not success', async () => {
    const w = world({ [join(DEFAULT_DIR, 'daemon.port.json')]: STALE });
    w.onSleep = (x) => { x.answering.add(5000); };
    expect(await kindOf(direct(deps(w)))).toMatchObject({ kind: 'timeout' });
  });

  it('a new pid that is not alive is not success', async () => {
    const w = world();
    w.onSleep = (x) => { up(x); x.alive.delete(31337); };
    expect(await kindOf(direct(deps(w)))).toMatchObject({ kind: 'timeout' });
  });

  it('a new pid whose port does not answer yet is not success', async () => {
    const w = world();
    w.onSleep = (x) => { up(x); x.answering.delete(6000); };
    expect(await kindOf(direct(deps(w)))).toMatchObject({ kind: 'timeout' });
  });

  it('the same pid as the stale file but dead (then reused by the new daemon) is accepted once alive and answering', async () => {
    const w = world({ [join(DEFAULT_DIR, 'daemon.port.json')]: STALE });
    w.alive.delete(2576);
    w.onSleep = (x) => { x.alive.add(2576); x.answering.add(5000); };
    expect(await direct(deps(w))).toMatchObject({ started: true, pid: 2576, port: 5000 });
  });
});

describe('startDaemon: failures after the spawn', () => {
  it('a spawn that throws is a loud error naming the command and the cause', async () => {
    const w = world();
    w.spawnThrows = new Error('EACCES');
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'spawn-failed', status: 502 });
    expect(r.message).toContain('machine daemon');
    expect(r.message).toContain('EACCES');
  });

  it('a child that reports an error event is the same error', async () => {
    const w = world();
    w.onSleep = (x) => x.child.emit('error', Object.assign(new Error('spawn machine ENOENT'), { code: 'ENOENT' }));
    expect(await kindOf(direct(deps(w)))).toMatchObject({ kind: 'spawn-failed' });
  });

  it('a daemon that exits before it answers names the exit code and says to run it in a terminal', async () => {
    const w = world();
    w.onSleep = (x) => x.child.emit('exit', 1, null);
    const r = await kindOf(direct(deps(w)));
    expect(r).toMatchObject({ kind: 'exited', status: 502 });
    expect(r.message).toContain('code 1');
    expect(r.message).toContain('machine daemon');
  });

  it('a daemon that never answers times out, says it may still be starting, and is not killed', async () => {
    const w = world();
    const r = await kindOf(direct(deps(w, { timeoutMs: 2_000 })));
    expect(r).toMatchObject({ kind: 'timeout', status: 504 });
    expect(r.message).toContain('2 s');
    expect(w.time).toBeGreaterThanOrEqual(2_000);
    expect(w.time).toBeLessThan(3_000);
    expect(w.child.unrefs).toBe(1);
  });
});

describe('startDaemon via orch (the supervised way)', () => {

  it('asks orch with `restart-job machine --json` (never trigger), spawns nothing itself, and returns when the daemon answers', async () => {
    const w = world();
    w.onSleep = up;
    expect(await viaOrch(deps(w))).toEqual({ started: true, pid: 31337, port: 6000, via: 'orch' });
    expect(w.orchCalls).toEqual([['restart-job', 'machine', '--json']]);
    expect(w.spawned).toEqual([]);
  });

  it('refuses without asking orch when the daemon already answers', async () => {
    const w = world({ [join(DEFAULT_DIR, 'daemon.port.json')]: STALE });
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
