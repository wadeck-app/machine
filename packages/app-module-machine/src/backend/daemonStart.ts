import { join } from 'node:path';
import { getErrorMessage } from '@wadeck-app/machine-core';

// The Start buttons of the admin page when the daemon is down (admin-ui.md, "Start the daemon"). Pure logic with spawn, files, clock and probes injected (no I/O here):
//   - mode `orch`: ask orch to start the supervised job (`orch restart-job machine`, never `trigger`: it ignores the liveness check and starts a second instance), then wait;
//   - mode `direct`: `machine daemon` by name (a global CLI), detached and hidden, NOT supervised, then wait.
// Neither mode falls back to the other: a refusal of orch is shown with orch's own text and the page offers the direct start as a second, explicit button.

const PORT_FILENAME = 'daemon.port.json';
/** The id of the startup job `machine startup enable` registers. */
export const ORCH_JOB_ID = 'machine';
const DIRECT_BUTTON = 'Start without orch (not supervised)';
const TERMINAL_ADVICE = 'run `machine daemon` in a terminal to see its error';
/** cmd.exe reads these inside the line it is given on Windows. */
const CMD_METACHARACTERS = /["%&^|<>]/;

export type DaemonStartKind = 'already-running' | 'machine-not-found' | 'bad-config-dir' | 'spawn-failed' | 'exited' | 'timeout' | 'orch-missing' | 'orch-refused' | 'orch-failed';

const STATUS: Record<DaemonStartKind, number> = {
  'already-running': 409,
  'machine-not-found': 409,
  'bad-config-dir': 409,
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
  /** The folder `machine` uses without `--config-dir`: the flag is passed only when `configDir` differs. */
  defaultConfigDir: string;
  platform: NodeJS.Platform;
  /** The PATH of this process, named in the error when `machine` is not on it. */
  pathText: string;
  /** The text of a file, or undefined when it does not exist. Throws for any other problem. */
  readFile(path: string): string | undefined;
  /** Where `machine` is on the PATH, or undefined. */
  findMachine(): string | undefined;
  isAlive(pid: number): boolean;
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

/** The port file as it was before the start: a stale one names a daemon that is gone. */
interface Before {
  stale: PortInfo | undefined;
  staleAlive: boolean;
}

function readPortInfo(d: DaemonStartDeps): PortInfo | undefined {
  let text: string | undefined;
  try {
    text = d.readFile(join(d.configDir, PORT_FILENAME));
  } catch {
    return undefined;
  }
  if (text === undefined) {
    return undefined;
  }
  try {
    const o = JSON.parse(text) as { pid?: unknown; port?: unknown } | null;
    if (o !== null && typeof o === 'object' && Number.isInteger(o.pid) && Number.isInteger(o.port)) {
      return { pid: o.pid as number, port: o.port as number };
    }
  } catch {
    // A corrupt file names no daemon: the new daemon replaces it.
  }
  return undefined;
}

async function refuseIfRunning(d: DaemonStartDeps): Promise<Before> {
  const stale = readPortInfo(d);
  // A live pid is NOT enough to refuse: the pid of a stopped daemon is often reused by another process (the real case: csrss.exe). Only an answer proves a daemon runs.
  if (stale !== undefined && (await d.answers(stale.port))) {
    throw new DaemonStartError('already-running', `the machine daemon already runs (pid ${stale.pid}, port ${stale.port}): reload the page`);
  }
  return { stale, staleAlive: stale !== undefined && d.isAlive(stale.pid) };
}

/**
 * Success: the port file names a live pid that answers and is not the daemon that was there before the spawn. The pid of the spawned process is never compared: on Windows
 * `machine` is a shim that starts the real daemon as a child, so the two differ.
 */
async function waitUntilUp(d: DaemonStartDeps, before: Before, watch: { failed: () => DaemonStartError | undefined }, timeoutError: () => DaemonStartError): Promise<PortInfo> {
  const deadline = d.now() + d.timeoutMs;
  for (;;) {
    await d.sleep(d.pollMs);
    const failure = watch.failed();
    if (failure !== undefined) {
      throw failure;
    }
    const info = readPortInfo(d);
    if (info !== undefined && d.isAlive(info.pid) && (before.stale === undefined || info.pid !== before.stale.pid || !before.staleAlive) && (await d.answers(info.port))) {
      return info;
    }
    if (d.now() >= deadline) {
      throw timeoutError();
    }
  }
}

const seconds = (ms: number): string => `${ms / 1000} s`;

/** What orch said, as one line: the `reason` of its JSON answer, else its own output. */
function orchText(r: { code: number; stdout: string; stderr: string }): string {
  try {
    const json = JSON.parse(r.stdout) as { reason?: unknown } | null;
    if (json !== null && typeof json === 'object' && typeof json.reason === 'string' && json.reason !== '') {
      return json.reason;
    }
  } catch {
    // Not JSON: its own output.
  }
  return r.stderr.trim() || r.stdout.trim() || `exit ${r.code} with no message`;
}

async function startViaOrch(d: DaemonStartDeps, before: Before): Promise<DaemonStarted> {
  let result: { code: number; stdout: string; stderr: string };
  try {
    result = await d.runOrch(['restart-job', ORCH_JOB_ID, '--json']);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') {
      throw new DaemonStartError('orch-missing', `orch is not installed (not found on the PATH of this app): install it, or press "${DIRECT_BUTTON}"`);
    }
    throw new DaemonStartError('orch-failed', `orch could not be run (${getErrorMessage(err)}): run \`orch status\` in a terminal, or press "${DIRECT_BUTTON}"`);
  }
  if (result.code !== 0) {
    throw new DaemonStartError('orch-refused', `orch did not start the job "${ORCH_JOB_ID}": ${orchText(result)}. Fix it in orch (\`orch logs --job ${ORCH_JOB_ID}\`), or press "${DIRECT_BUTTON}"`);
  }
  const info = await waitUntilUp(
    d,
    before,
    { failed: () => undefined },
    () => new DaemonStartError('timeout', `orch accepted the start, but no daemon answered within ${seconds(d.timeoutMs)}: reload the page, else run \`orch logs --job ${ORCH_JOB_ID}\``),
  );
  return { started: true, pid: info.pid, port: info.port, via: 'orch' };
}

async function startDirect(d: DaemonStartDeps, before: Before): Promise<DaemonStarted> {
  if (d.findMachine() === undefined) {
    throw new DaemonStartError('machine-not-found', `\`machine\` is not on the PATH of this app (PATH: ${d.pathText}): install it with \`npm i -g @wadeck-app/machine-cli\` or add its folder to the PATH, then restart app-core`);
  }
  const custom = d.configDir !== d.defaultConfigDir;
  if (d.platform === 'win32' && custom && CMD_METACHARACTERS.test(d.configDir)) {
    throw new DaemonStartError('bad-config-dir', `the config dir ${d.configDir} holds a character cmd.exe would read as a command (one of " % & ^ | < >): use another folder, or start the daemon by hand`);
  }
  const machineArgs = ['daemon', ...(custom ? ['--config-dir', d.configDir] : [])];
  // On Windows `machine` is a .cmd shim: Node cannot spawn it directly, cmd.exe resolves it by name.
  const [command, args] = d.platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'machine', ...machineArgs]] as const : ['machine', machineArgs] as const;
  const line = `machine ${machineArgs.join(' ')}`;
  let child: ChildLike;
  try {
    child = d.spawn(command, [...args], { detached: true, stdio: 'ignore', windowsHide: true });
  } catch (e) {
    throw new DaemonStartError('spawn-failed', `could not start \`${line}\`: ${(e as Error).message}; ${TERMINAL_ADVICE}`);
  }
  let failure: DaemonStartError | undefined;
  child.once('error', (e) => {
    failure = new DaemonStartError('spawn-failed', `could not start \`${line}\`: ${getErrorMessage(e)}; ${TERMINAL_ADVICE}`);
  });
  child.once('exit', (code, signal) => {
    failure = new DaemonStartError('exited', `the daemon exited before it answered (${code === null ? `signal ${String(signal)}` : `code ${code}`}): ${TERMINAL_ADVICE}`);
  });
  // Detached and unreferenced: it outlives this process and is never killed here, even on a timeout (it may just be slow).
  child.unref();
  const info = await waitUntilUp(
    d,
    before,
    { failed: () => failure },
    () => new DaemonStartError('timeout', `the daemon did not answer within ${seconds(d.timeoutMs)}: it may still be starting, reload the page; else ${TERMINAL_ADVICE}`),
  );
  return { started: true, pid: info.pid, port: info.port };
}

export async function startDaemon(d: DaemonStartDeps, mode: 'orch' | 'direct'): Promise<DaemonStarted> {
  const before = await refuseIfRunning(d);
  return mode === 'orch' ? startViaOrch(d, before) : startDirect(d, before);
}
