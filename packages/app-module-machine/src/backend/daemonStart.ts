import { dirname, join } from 'node:path';

// The Start buttons of the admin page when the daemon is down (admin-ui.md, "Start the daemon"). Pure logic with spawn, files, clock and probe injected (no I/O here):
//   - mode `orch`: ask orch to start the supervised job (`orch restart-job machine`, never `trigger`: it ignores the liveness check and starts a second instance), then wait;
//   - mode `direct`: the same command as the startup job, detached and hidden, NOT supervised, then wait.
// Neither mode falls back to the other: a refusal of orch is shown with orch's own text and the page offers the direct start as a second, explicit button.

/** Same name as machine-cli daemonPortFile.ts DAEMON_LAUNCH_FILENAME (the daemon writes it; `daemonStart.test.ts` and `daemonEntry.test.ts` pin it). */
export const DAEMON_LAUNCH_FILENAME = 'daemon.launch.json';
const PORT_FILENAME = 'daemon.port.json';
/** The id of the startup job `machine startup enable` registers. */
export const ORCH_JOB_ID = 'machine';
const DIRECT_BUTTON = 'Start without orch (not supervised)';
const TERMINAL_ADVICE = 'run `machine daemon` in a terminal to see its error';

export type DaemonStartKind = 'already-running' | 'no-launch' | 'command-not-found' | 'spawn-failed' | 'exited' | 'timeout' | 'orch-missing' | 'orch-refused' | 'orch-failed';

const STATUS: Record<DaemonStartKind, number> = {
  'already-running': 409,
  'no-launch': 409,
  'command-not-found': 409,
  'spawn-failed': 502,
  exited: 502,
  timeout: 504,
  'orch-missing': 409,
  'orch-refused': 409,
  'orch-failed': 502,
};

/** A start that did not happen or did not succeed. The message names the cause and the fix. */
export class DaemonStartError extends Error {
  readonly status: number;
  constructor(readonly kind: DaemonStartKind, message: string) {
    super(message);
    this.name = 'DaemonStartError';
    this.status = STATUS[kind];
  }
}

/** The part of a ChildProcess this logic uses. */
export interface ChildLike {
  pid: number | undefined;
  once(event: 'error' | 'exit', cb: (...args: any[]) => void): unknown;
  unref(): void;
}

export interface DaemonStartDeps {
  configDir: string;
  platform: NodeJS.Platform;
  /** Where the dev checkout fallback starts looking for dist/machine.cjs. */
  cwd: string;
  /** The node that runs this module (used with the dev checkout fallback only). */
  execPath: string;
  /** The text of a file, or undefined when it does not exist. Throws for any other problem. */
  readFile(path: string): string | undefined;
  exists(path: string): boolean;
  /** Whether something answers HTTP on this loopback port (any status). */
  answers(port: number): Promise<boolean>;
  spawn(command: string, args: string[], options: { detached: true; stdio: 'ignore'; windowsHide: true }): ChildLike;
  /** Runs orch with these arguments. Rejects with `code: 'ENOENT'` when orch is not installed. */
  runOrch(args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
  sleep(ms: number): Promise<void>;
  now(): number;
  timeoutMs: number;
  pollMs: number;
}

export interface DaemonStarted {
  started: true;
  pid: number;
  port: number;
  via?: 'orch';
}

interface PortInfo {
  pid: number;
  port: number;
}

function readPortInfo(d: DaemonStartDeps): PortInfo | undefined {
  let text: string | undefined;
  try {
    text = d.readFile(join(d.configDir, PORT_FILENAME));
  } catch {
    return undefined;
  }
  if (text === undefined) return undefined;
  try {
    const o = JSON.parse(text) as { pid?: unknown; port?: unknown } | null;
    if (o !== null && typeof o === 'object' && Number.isInteger(o.pid) && Number.isInteger(o.port)) return { pid: o.pid as number, port: o.port as number };
  } catch {
    // A corrupt file names no daemon: the new daemon replaces it.
  }
  return undefined;
}

async function refuseIfRunning(d: DaemonStartDeps): Promise<void> {
  const info = readPortInfo(d);
  // A live pid is NOT enough to refuse: the pid of a stopped daemon is often reused by another process (the real case: csrss.exe). Only an answer proves a daemon runs.
  if (info !== undefined && (await d.answers(info.port))) {
    throw new DaemonStartError('already-running', `the machine daemon already runs (pid ${info.pid}, port ${info.port}): reload the page`);
  }
}

/** The command of the startup job: the launch record the daemon wrote, else dist/machine.cjs of a dev checkout above the working folder. */
function launchOf(d: DaemonStartDeps): { execPath: string; scriptPath: string } {
  const file = join(d.configDir, DAEMON_LAUNCH_FILENAME);
  const text = (() => {
    try {
      return d.readFile(file);
    } catch (e) {
      throw new DaemonStartError('no-launch', `cannot read ${file} (${(e as Error).message}): check its permissions, or start the daemon by hand with \`machine daemon\``);
    }
  })();
  if (text !== undefined) {
    type Launch_ = { execPath?: unknown; scriptPath?: unknown };
    let parsed = null as Launch_ | null;
    try {
      parsed = JSON.parse(text) as Launch_ | null;
    } catch {
      parsed = null;
    }
    if (parsed === null || typeof parsed.execPath !== 'string' || parsed.execPath === '' || typeof parsed.scriptPath !== 'string' || parsed.scriptPath === '') {
      throw new DaemonStartError('no-launch', `${file} does not hold the execPath and scriptPath of the daemon: delete it and start the daemon once by hand with \`machine daemon\` (it is written again at each start)`);
    }
    return { execPath: parsed.execPath, scriptPath: parsed.scriptPath };
  }
  let dir = d.cwd;
  for (;;) {
    const candidate = join(dir, 'dist', 'machine.cjs');
    if (d.exists(candidate)) return { execPath: d.execPath, scriptPath: candidate };
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new DaemonStartError('no-launch', `no record of how the daemon is started (${file} is missing, written by the daemon at each start): start it once by hand with \`machine daemon\`, or run \`machine startup enable\``);
}

async function waitUntilUp(d: DaemonStartDeps, accept: (info: PortInfo) => boolean, watch: { failed: () => DaemonStartError | undefined }, timeoutError: () => DaemonStartError): Promise<PortInfo> {
  const deadline = d.now() + d.timeoutMs;
  for (;;) {
    await d.sleep(d.pollMs);
    const failure = watch.failed();
    if (failure !== undefined) throw failure;
    const info = readPortInfo(d);
    if (info !== undefined && accept(info) && (await d.answers(info.port))) return info;
    if (d.now() >= deadline) throw timeoutError();
  }
}

const seconds = (ms: number): string => `${ms / 1000} s`;

/** What orch said, as one line: the `reason` of its JSON answer, else its own output. */
function orchText(r: { code: number; stdout: string; stderr: string }): string {
  try {
    const json = JSON.parse(r.stdout) as { reason?: unknown } | null;
    if (json !== null && typeof json === 'object' && typeof json.reason === 'string' && json.reason !== '') return json.reason;
  } catch {
    // Not JSON: its own output.
  }
  return r.stderr.trim() || r.stdout.trim() || `exit ${r.code} with no message`;
}

async function startViaOrch(d: DaemonStartDeps): Promise<DaemonStarted> {
  let result: { code: number; stdout: string; stderr: string };
  try {
    result = await d.runOrch(['restart-job', ORCH_JOB_ID, '--json']);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') {
      throw new DaemonStartError('orch-missing', `orch is not installed (it was not found on the PATH of this app): install it and run \`machine startup enable\`, or press "${DIRECT_BUTTON}"`);
    }
    throw new DaemonStartError('orch-failed', `orch could not be run (${err.message}): run \`orch status\` in a terminal, or press "${DIRECT_BUTTON}"`);
  }
  if (result.code !== 0) {
    throw new DaemonStartError('orch-refused', `orch did not start the job "${ORCH_JOB_ID}": ${orchText(result)}. Fix it in orch (\`orch logs --job ${ORCH_JOB_ID}\`), or press "${DIRECT_BUTTON}"`);
  }
  const info = await waitUntilUp(
    d,
    () => true,
    { failed: () => undefined },
    () => new DaemonStartError('timeout', `orch accepted the start, but no daemon answered within ${seconds(d.timeoutMs)}: it may still be starting, reload the page; else ${TERMINAL_ADVICE}, then \`orch logs --job ${ORCH_JOB_ID}\``),
  );
  return { started: true, pid: info.pid, port: info.port, via: 'orch' };
}

async function startDirect(d: DaemonStartDeps): Promise<DaemonStarted> {
  const launch = launchOf(d);
  for (const [what, path] of [['node', launch.execPath], ['the daemon bundle', launch.scriptPath]] as const) {
    if (!d.exists(path)) {
      throw new DaemonStartError('command-not-found', `${what} ${path} no longer exists (it is the command the daemon was last started with): start the daemon once by hand with \`machine daemon\` from the current install, then it is recorded again`);
    }
  }
  const command = launch.execPath;
  const args = [launch.scriptPath, 'daemon', '--config-dir', d.configDir];
  let child: ChildLike;
  try {
    child = d.spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  } catch (e) {
    throw new DaemonStartError('spawn-failed', `could not start ${command} ${args.join(' ')}: ${(e as Error).message}; check the path and its permissions, or ${TERMINAL_ADVICE}`);
  }
  let failure: DaemonStartError | undefined;
  child.once('error', (e) => {
    failure = new DaemonStartError('spawn-failed', `could not start ${command} ${args.join(' ')}: ${e.message}; check the path and its permissions, or ${TERMINAL_ADVICE}`);
  });
  child.once('exit', (code, signal) => {
    failure = new DaemonStartError('exited', `the daemon exited before it answered (${code === null ? `signal ${String(signal)}` : `code ${code}`}): ${TERMINAL_ADVICE}`);
  });
  // Detached and unreferenced: it outlives this process and is never killed here, even on a timeout (it may just be slow).
  child.unref();
  const pid = child.pid;
  const info = await waitUntilUp(
    d,
    // The file of the previous (stale) run names another pid: only the daemon this call started counts.
    (i) => pid !== undefined && i.pid === pid,
    { failed: () => failure },
    () => new DaemonStartError('timeout', `the daemon was started (pid ${String(pid)}) but did not answer within ${seconds(d.timeoutMs)}: it may still be starting, reload the page; else ${TERMINAL_ADVICE}`),
  );
  return { started: true, pid: info.pid, port: info.port };
}

export async function startDaemon(d: DaemonStartDeps, mode: 'orch' | 'direct'): Promise<DaemonStarted> {
  await refuseIfRunning(d);
  return mode === 'orch' ? startViaOrch(d) : startDirect(d);
}
