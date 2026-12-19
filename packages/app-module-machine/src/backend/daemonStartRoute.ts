import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { delimiter, join } from 'node:path';
import { errorBody } from './errorBody.js';
import { checkModuleHeader } from './guard.js';
import { DaemonStartError, startDaemon, type DaemonStartDeps } from './daemonStart.js';

// `POST /daemon/start` {"mode": "orch" | "direct"}: the Start buttons of the admin page when the daemon is down (admin-ui.md, "Start the daemon"). `sensitive` (the app-core
// PIN) plus the module header: it makes the machine start a process. No default mode: the page names the one the person pressed. The logic is daemonStart.ts; this file
// only wires the real spawn, files, clock and probes.

interface ReplyLike {
  code(status: number): ReplyLike;
  send(body: unknown): unknown;
}

interface RouteContext {
  registerRoute(method: string, subPath: string, handler: (req: unknown, reply: ReplyLike) => unknown, options?: { effect: 'read' | 'write' | 'sensitive' }): void;
}

const START_TIMEOUT_MS = 10_000;
const POLL_MS = 500;
const ORCH_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 2_000;

/** Whether something answers HTTP on this loopback port (any status: the token is not needed to know a daemon listens). */
function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ hostname: '127.0.0.1', port, method: 'GET', path: '/' }, (res) => {
      res.resume();
      resolve(true);
    });
    req.setTimeout(PROBE_TIMEOUT_MS, () => req.destroy());
    req.on('error', () => resolve(false));
    req.end();
  });
}

/** orch on the PATH (Windows installs `orch.exe` or the batch file `orch.cmd`). */
function findOrch(env: NodeJS.ProcessEnv): string | undefined {
  const dirs = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter((d) => d !== '');
  for (const dir of dirs) {
    for (const name of ['orch.exe', 'orch.cmd']) {
      if (existsSync(join(dir, name))) return join(dir, name);
    }
  }
  return undefined;
}

function runOrch(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let child;
    if (process.platform === 'win32') {
      const found = findOrch(process.env);
      if (found === undefined) return reject(Object.assign(new Error('orch.exe or orch.cmd not found on the PATH'), { code: 'ENOENT' }));
      // Only constant words reach here (restart-job, the job id, --json): quoting the path is enough for cmd.exe.
      child = /\.exe$/i.test(found) ? spawn(found, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) : spawn(`"${found}" ${args.join(' ')}`, [], { windowsHide: true, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } else {
      child = spawn('orch', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`orch did not answer within ${ORCH_TIMEOUT_MS / 1000} s`));
    }, ORCH_TIMEOUT_MS);
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString(); });
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString(); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  });
}

function realDeps(configDir: string): DaemonStartDeps {
  return {
    configDir,
    platform: process.platform,
    cwd: process.cwd(),
    execPath: process.execPath,
    readFile: (path) => {
      try {
        return readFileSync(path, 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw e;
      }
    },
    exists: existsSync,
    answers,
    spawn: (command, args, options) => {
      const child = spawn(command, args, options);
      return { pid: child.pid, once: (event, cb) => child.once(event, cb), unref: () => child.unref() };
    },
    runOrch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    timeoutMs: START_TIMEOUT_MS,
    pollMs: POLL_MS,
  };
}

export function registerDaemonStartRoute(
  ctx: RouteContext,
  configDir: () => string,
  start: (d: DaemonStartDeps, mode: 'orch' | 'direct') => Promise<unknown> = startDaemon,
): void {
  // A second press (or a second tab) while a start runs would start a second daemon.
  let running = false;
  ctx.registerRoute('POST', '/daemon/start', async (req, reply) => {
    const refusal = checkModuleHeader(req);
    if (refusal !== undefined) return reply.code(refusal.status).send(errorBody(refusal.status, 'module_header', refusal.error));
    const body = typeof req === 'object' && req !== null ? (req as { body?: unknown }).body : undefined;
    const mode = typeof body === 'object' && body !== null ? (body as { mode?: unknown }).mode : undefined;
    if (mode !== 'orch' && mode !== 'direct') {
      return reply.code(400).send(errorBody(400, 'bad_request', 'expected {"mode": "orch"} (ask orch to start the supervised job) or {"mode": "direct"} (start the daemon without orch, not supervised): the page sends the one pressed'));
    }
    if (running) return reply.code(409).send(errorBody(409, 'in_progress', 'the daemon is already being started by another press: wait for it to finish, then reload the page'));
    running = true;
    try {
      return reply.code(200).send(await start(realDeps(configDir()), mode));
    } catch (err) {
      if (err instanceof DaemonStartError) return reply.code(err.status).send(errorBody(err.status, err.kind, err.message));
      return reply.code(500).send(errorBody(500, 'internal', `could not start the daemon: ${err instanceof Error ? err.message : String(err)}`));
    } finally {
      running = false;
    }
  }, { effect: 'sensitive' });
}
