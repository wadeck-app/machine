import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, realpathSync, rmdirSync } from 'node:fs';
import { delimiter, dirname, join, posix, resolve } from 'node:path';
import { ConfigDir } from '@wadeck-app/shared-cli/ConfigDir';
import { daemonPortFile, readDaemonState, type DaemonState } from './daemonPortFile.js';
import { pruneStaged, type BinaryDeps, type PruneResult } from './platformBinary.js';

// Registration of the daemon as an orch startup job (spec: startup.md, packaging.md, decision 126). Library only: no I/O besides
// running orch and removing the staged launchers of an older release.

/** Id of the orch job. */
export const STARTUP_JOB_ID = 'machine';
/** orch can start its daemon on a first call: give it time, but never hang forever. */
const ORCH_TIMEOUT_MS = 60_000;
const NOT_INSTALLED = 'orch is not installed: npm i -g @wadeck-app/orchestrator-cli';
/** The bundle the Go launcher is built to find (ci/launcher.config.json, packaging.md section 3.3). */
export const LAUNCHER_BUNDLE_SPEC = '@wadeck-app/machine-cli/machine.cjs';

export class StartupError extends Error {}

/** orch is not on this machine: callers that can do without it (post-update) test the type, not the wording. */
export class OrchNotInstalledError extends StartupError {
  constructor() {
    super(NOT_INSTALLED);
  }
}

/** The program to run for orch. Production never sets it (there is no option for it); tests inject a stub. */
export interface OrchCommand {
  file: string;
  /** Arguments put before the orch ones (the script of a stub run by node). */
  args?: string[];
}

/** The one form `enable` registers, on every platform: `"<absolute node>" "<bundle>" daemon` (decision 126). */
export type DaemonForm = 'node';

/**
 * Forms a STORED command can have. The two legacy forms were registered by releases before decision 126 and are only recognised
 * (migrated by `enable`, removed by `disable`): `legacy-launcher` runs the staged Go launcher, `legacy-launcher-wrapper` runs it
 * through `wscript.exe` and `machine-daemon.vbs` (Windows).
 */
export type RegisteredForm = DaemonForm | 'legacy-launcher' | 'legacy-launcher-wrapper' | 'unknown';

/** What is running, to build the command orch must run later. */
export interface DaemonSource {
  platform: NodeJS.Platform;
  /** Absolute path of node. */
  execPath: string;
  /** Absolute path of the bundle run by node. */
  scriptPath?: string;
  /** Only the tests of the text of the LEGACY launcher commands set it (code deleted by release 2): `enable` never builds a launcher command. */
  launcher?: { exe: string; bundleOverride?: string; wrapper?: WrapperPlan };
}

/** The legacy Windows wrapper: wscript.exe (absolute), the staged script and its exact content (configuration folder included). */
export interface WrapperPlan {
  wscript: string;
  vbs: string;
  content: string;
}

export interface StartupContext {
  configDir: string;
  orch?: OrchCommand;
  /** Tests: a ready-made source (node, bundle, platform) instead of the running process. */
  daemon?: DaemonSource;
  /** Decides how the real orch is started (Windows runs `orch.cmd` through cmd.exe). */
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** Library only (no CLI flag): another job id than `machine`, for a check against the real orch that must not touch the real job. */
  id?: string;
  /** Library only (no CLI flag): false leaves `--restart-on-exit` out. Default true. */
  restartOnExit?: boolean;
  /** Absolute path of the running bundle. Default: the script node runs. */
  bundlePath?: string;
  /** Tests: the node that runs `enable`. Default process.execPath. */
  execPath?: string;
  /** Tests: the fs that removes the staged launchers of an older release. */
  binary?: Pick<BinaryDeps, 'fs'>;
  /**
   * `enable` of a job registered by an older release restarts the running daemon at once (`orch ensure --restart-if-changed`). Called with the stored form
   * BEFORE that, only when the job is such a legacy one and `restartIfChanged` is not false: lets the caller tell what the restart cuts.
   */
  beforeLegacyRestart?: (form: RegisteredForm) => Promise<void>;
  /** Tests: whether a file exists (the node of the stored job). Default: existsSync. */
  pathExists?: (path: string) => boolean;
  /**
   * `ensure --restart-if-changed`: a changed command restarts the running daemon at once. false (an AUTOMATIC update) changes the stored command only:
   * the busy-aware restart of post-update then relaunches the daemon through it (decision 122, T-76). Default true.
   */
  restartIfChanged?: boolean;
  /** `enable` starts the daemon now when it is not running. false (`--no-start`, post-update) registers the job only. Default true. */
  start?: boolean;
  /** How long `enable` waits for the started daemon to write its port file. Default 15 s (orch's own wait for a restart is 15 s). */
  startWaitMs?: number;
  /** Poll interval of that wait (tests). Default 200 ms. */
  startPollMs?: number;
  /** Tests: whether a pid is alive. Default: process.kill(pid, 0). */
  isAlive?: (pid: number) => boolean;
}

const START_WAIT_MS = 15_000;
const START_POLL_MS = 200;

/**
 * Windows: double quotes (cmd.exe), the backslashes that end the value doubled (`"D:\"` would escape its closing quote). Elsewhere: single quotes,
 * where `$`, a backtick, `&`, `;` and a backslash are literal. Refused with the fix: a control character (line break...), `"` and `%` on Windows,
 * a single quote elsewhere (orch carries no quote inside a single-quoted path, packaging.md section 8).
 */
export function quoteArg(value: string, platform: NodeJS.Platform): string {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(value)) {
    throw new StartupError(`the path ${JSON.stringify(value)} contains a control character (such as a line break), which cannot be quoted safely in a job command: move machine (or its configuration folder) to a path without it`);
  }
  if (platform === 'win32') {
    for (const bad of ['"', '%']) {
      if (value.includes(bad)) throw new StartupError(`the path ${value} contains ${bad}, which cannot be quoted safely for cmd.exe: move machine to a path without it`);
    }
    return `"${value.replace(/\\+$/, (run) => run + run)}"`;
  }
  if (value.includes("'")) {
    throw new StartupError(`the path ${value} contains a single quote, which orch cannot carry in the job command: move machine (or its configuration folder) to a path without it`);
  }
  return `'${value}'`;
}

/** First 12 hex digits of the sha256 of the wrapper script: the argument that ties the job command to the script content. */
export function wrapperHash(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 12);
}

/** PATH of the job when orch gives it none (or an empty one): the standard system directories. */
export const JOB_PATH_FALLBACK = '/usr/local/bin:/usr/bin:/bin';

/** Directory of the node that runs `enable` (Unix form: `dirname(execPath)` with `/`). */
function nodeDirOf(source: DaemonSource): string {
  return posix.dirname(source.execPath);
}

/** The shell string orch will run: the `"<node>" "<bundle>" daemon` node form (a legacy launcher form only when a test sets `source.launcher`). */
export function daemonCommand(source: DaemonSource, configDir?: string): string {
  const q = (v: string) => quoteArg(v, source.platform);
  if (source.scriptPath === undefined || !/\.(cjs|mjs|js)$/.test(source.scriptPath)) {
    throw new StartupError(
      `machine startup needs the single-file bundle, but it runs from ${source.scriptPath ?? 'no script'}: build the bundle with \`npm run bundle\` and run \`node dist/machine.cjs startup enable\``,
    );
  }
  let command: string;
  if (source.launcher) {
    const { exe, bundleOverride, wrapper } = source.launcher;
    if (source.platform !== 'win32') {
      // orch passes the string to sh and does not support a quote inside a path of this form (orch-owner, packaging.md section 8).
      for (const path of [exe, bundleOverride, configDir, nodeDirOf(source)]) {
        if (path !== undefined && path.includes("'")) {
          throw new StartupError(`the path ${path} contains a single quote, which orch cannot carry in the launcher command: move machine (or its configuration folder) to a path without it`);
        }
      }
    }
    if (bundleOverride !== undefined && source.platform === 'win32') {
      // The wrapper script carries the override and the configuration folder; the job command only names the script.
      // The script ignores its argument: the content hash changes the command when only the script changes (a moved bundle), so `orch --restart-if-changed` restarts the daemon.
      if (wrapper !== undefined) return `${q(wrapper.wscript)} //B //Nologo ${q(wrapper.vbs)} ${wrapperHash(wrapper.content)}`;
      throw new StartupError(
        `the launcher cannot find the bundle ${bundleOverride} from its staged folder: it only looks under <folder of node>\\node_modules\\${LAUNCHER_BUNDLE_SPEC}, and the Windows job cannot carry LAUNCHER_BUNDLE_OVERRIDE through orch.cmd. Make the global modules of machine live next to node.exe (npm prefix = the folder of node.exe), run \`npm i -g @wadeck-app/machine-cli\` again, then \`machine startup enable\``,
      );
    }
    // Unix only: the job runs under `sh -c` (orch supervisor), which expands the PATH part; the launcher starts node by name.
    const pathPart = source.platform === 'win32' ? '' : `PATH=${q(nodeDirOf(source))}:"\${PATH:-${JOB_PATH_FALLBACK}}" `;
    command = `${bundleOverride === undefined ? '' : `LAUNCHER_BUNDLE_OVERRIDE=${q(bundleOverride)} `}${pathPart}${q(exe)} daemon`;
  } else {
    // Unix: the directory of node goes in front of the PATH of the job (the shell of orch expands the PATH part), so what the daemon starts with
    // `#!/usr/bin/env node` (orch, npm) finds the same node. Windows has no such part: the child inherits the PATH of the session.
    if (source.platform !== 'win32' && !posix.isAbsolute(source.execPath)) {
      throw new StartupError(`the node path ${source.execPath} is not absolute, so its folder cannot be put in front of the PATH of the job: run \`machine startup enable\` with the absolute path of node`);
    }
    const pathPart = source.platform === 'win32' ? '' : `PATH=${q(nodeDirOf(source))}:"\${PATH:-${JOB_PATH_FALLBACK}}" `;
    command = `${pathPart}${q(source.execPath)} ${q(source.scriptPath)} daemon`;
  }
  return configDir === undefined ? command : `${command} --config-dir ${q(configDir)}`;
}

/**
 * LAUNCHER_BUNDLE_OVERRIDE to hand the launcher, or undefined for none (port of orch launcher-bundle.ts). The launcher,
 * staged outside node_modules, finds the bundle by itself only at `<folder of node>/node_modules/<spec>`; any other bundle
 * (a checkout, a Windows global prefix in %APPDATA%, a Unix prefix with lib/) must be named.
 */
export function launcherBundleOverride(opts: { bundle: string; spec: string; nodeDir: string | null; realpath?: (p: string) => string }): string | undefined {
  if (opts.nodeDir === null) return opts.bundle;
  const real = opts.realpath ?? realpathSync;
  const found = join(opts.nodeDir, 'node_modules', ...opts.spec.split('/'));
  try {
    return real(found) === real(opts.bundle) ? undefined : opts.bundle;
  } catch {
    // The launcher's own lookup (a stat) fails the same way: it would not find the bundle, so it must be told.
    return opts.bundle;
  }
}

/** The environment prefixes machine writes: LAUNCHER_BUNDLE_OVERRIDE='<bundle>' (legacy) and PATH='<node dir>':"${PATH:-...}", in this order, each optional. */
function withoutEnvPrefixes(command: string): string {
  return command.replace(/^(?:LAUNCHER_BUNDLE_OVERRIDE='(?:[^']|'\\'')*'\s+)?(?:PATH='(?:[^']|'\\'')*':"\$\{PATH:-[^}"]*\}"\s+)?/, '');
}

/** The quoted word (double or single quotes) that starts `text`, unquoted, and what follows it. */
function leadingQuoted(text: string): { value: string; rest: string } | undefined {
  const double = /^"([^"]*)"\s*/.exec(text);
  if (double) return { value: double[1]!, rest: text.slice(double[0].length) };
  const single = /^'((?:[^']|'\\'')*)'\s*/.exec(text);
  if (single) return { value: single[1]!.replace(/'\\''/g, "'"), rest: text.slice(single[0].length) };
  return undefined;
}

const DAEMON_TAIL = /^daemon(?:\s+--config-dir\s+(?:"[^"]*"|'(?:[^']|'\\'')*'))?$/;
/** node, node.exe, nodejs, node24, node-24, node24.exe: the names a node executable is installed under. */
const NODE_NAME = /^node(?:js)?(?:[-_.]?\d+(?:\.\d+)*)?(?:\.exe)?$/i;

/**
 * Which form a stored command is. The node form is recognised by its SHAPE (`<program> <script .cjs/.mjs/.js> daemon [--config-dir <dir>]`, optional PATH part)
 * AND the program: a name node/nodejs/nodeNN(.exe), or exactly `thisNode` (the node that runs on this machine, whatever its name: a SEA, a renamed copy).
 * The legacy launcher is a program named machine(.exe) that takes `daemon` directly. Anything else is `unknown`, never guessed: `disable` refuses it.
 */
export function registeredForm(command: string, thisNode?: string): RegisteredForm {
  const rest = withoutEnvPrefixes(command);
  if (/^"[^"]*[\\/]wscript\.exe"\s+\/\/B\s+\/\/Nologo\s+"[^"]*[\\/]machine-daemon\.vbs"(?:\s+[0-9a-f]{12})?$/i.test(rest)) return 'legacy-launcher-wrapper';
  const program = leadingQuoted(rest);
  if (program === undefined) return 'unknown';
  const name = program.value.split(/[\\/]/).pop() ?? '';
  const script = leadingQuoted(program.rest);
  if (script !== undefined && /\.(cjs|mjs|js)$/i.test(script.value) && DAEMON_TAIL.test(script.rest)) {
    return NODE_NAME.test(name) || (thisNode !== undefined && sameProgram(program.value, thisNode)) ? 'node' : 'unknown';
  }
  if (/^machine(\.exe)?$/i.test(name)) return 'legacy-launcher';
  return 'unknown';
}

/** Same executable path: case-insensitive for a Windows drive path. */
function sameProgram(a: string, b: string): boolean {
  return a === b || (/^[A-Za-z]:[\\/]/.test(a) && a.toLowerCase() === b.toLowerCase());
}

/** The node of THIS machine, to recognise a stored node form whose program has an unusual name. */
function thisNodeOf(ctx: StartupContext): string {
  return ctx.daemon?.execPath ?? ctx.execPath ?? process.execPath;
}

/** What `enable` would run now. */
interface DaemonPlan {
  source: DaemonSource;
  form: DaemonForm;
}

/** Always the node form: the running node (`process.execPath`, absolute) and the running bundle. No launcher is staged, no wrapper written. */
function planDaemon(ctx: StartupContext): DaemonPlan {
  if (ctx.daemon) {
    const { launcher: _legacy, ...source } = ctx.daemon;
    return { source, form: 'node' };
  }
  const platform = ctx.platform ?? process.platform;
  const bundle = ctx.bundlePath ?? (process.argv[1] ? resolve(process.argv[1]) : undefined);
  return { source: { platform, execPath: ctx.execPath ?? process.execPath, ...(bundle === undefined ? {} : { scriptPath: bundle }) }, form: 'node' };
}

/** The --config-dir value of the job, or undefined for the default folder: orch's own environment is not the user's. */
function nonDefaultConfigDir(ctx: StartupContext): string | undefined {
  const dir = resolve(ctx.configDir);
  return dir === resolve(ConfigDir.get('machine')) ? undefined : dir;
}

/** The command `enable` writes now. `--config-dir` is added only when this is not the default folder: orch's own environment is not the user's. */
function expectedCommand(ctx: StartupContext, plan: DaemonPlan): string {
  return daemonCommand(plan.source, nonDefaultConfigDir(ctx));
}

/** First match of `name` on PATH (Windows: with a PATHEXT extension; a bare file is a shim that cmd.exe cannot run). */
export function findOnPath(name: string, env: Record<string, string | undefined>, platform: NodeJS.Platform): string | undefined {
  const separator = platform === 'win32' ? ';' : delimiter;
  const folders = (env.PATH ?? env.Path ?? '').split(separator).filter((f) => f.length > 0);
  const extensions = platform === 'win32' ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e.length > 0).map((e) => e.toLowerCase()) : [''];
  for (const folder of folders) {
    for (const ext of extensions) {
      const candidate = join(folder, `${name}${ext}`);
      if (!existsSync(candidate)) continue;
      if (platform !== 'win32') {
        try {
          accessSync(candidate, constants.X_OK);
        } catch {
          continue;
        }
      }
      return candidate;
    }
  }
  return undefined;
}

/** One command line for cmd.exe: program and arguments quoted, quotes inside an argument escaped. */
export function buildShellLine(file: string, args: string[]): string {
  for (const part of [file, ...args]) {
    const meta = /[&|<>^%]/.exec(part);
    if (meta) throw new StartupError(`cannot pass "${meta[0]}" to orch through cmd.exe (in: ${part}): move machine to a path without it`);
  }
  return [file, ...args].map((p) => `"${p.replace(/"/g, '\\"')}"`).join(' ');
}

interface OrchResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runOrch(ctx: StartupContext, args: string[]): Promise<OrchResult> {
  const platform = ctx.platform ?? process.platform;
  let file: string;
  let argv: string[];
  let shell = false;
  if (ctx.orch) {
    file = ctx.orch.file;
    argv = [...(ctx.orch.args ?? []), ...args];
  } else if (platform === 'win32') {
    const found = findOnPath('orch', ctx.env ?? process.env, platform);
    if (found === undefined) return Promise.reject(new OrchNotInstalledError());
    if (/\.exe$/i.test(found)) {
      file = found;
      argv = args;
    } else {
      // orch.cmd is a batch file: it needs cmd.exe.
      file = buildShellLine(found, args);
      argv = [];
      shell = true;
    }
  } else {
    file = 'orch';
    argv = args;
  }
  return new Promise((resolvePromise, reject) => {
    const child = spawn(file, argv, { windowsHide: true, shell, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new StartupError(`orch did not answer within ${ORCH_TIMEOUT_MS / 1000} s (orch ${args.join(' ')}): run \`orch status\` to see whether its daemon is stuck`));
    }, ORCH_TIMEOUT_MS);
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(e.code === 'ENOENT' ? new OrchNotInstalledError() : new StartupError(`cannot run orch: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
  });
}

/** Never silent: every non-zero exit of orch becomes a message that says what to do. */
function orchFailure(result: OrchResult, args: string[], retry: string): StartupError {
  const output = result.stderr.trim() || result.stdout.trim();
  switch (result.code) {
    case 2:
      return new StartupError(`the orch daemon could not be started: run \`orch status\`${output ? ` (orch said: ${output})` : ''}`);
    case 4:
      return new StartupError(
        `internal error: orch refused its arguments (usage error, exit 4): \`orch ${args.join(' ')}\`${output ? ` (orch said: ${output})` : ''}. This is a bug of machine, or the installed orch is older than the one machine expects (npm i -g @wadeck-app/orchestrator-cli)`,
      );
    case 1:
      return new StartupError(`orch failed (exit 1): ${output || '(no message)'}\nfix what orch reports, then run \`${retry}\` again`);
    default:
      return new StartupError(`orch failed (exit ${result.code}) on \`orch ${args.join(' ')}\`: ${output || '(no message)'}\nrun \`orch status\`, then \`${retry}\` again`);
  }
}

/** `added machine`, or JSON in which one string field holds the outcome (the JSON shape is not part of the frozen contract). */
function parseOutcome<T extends string>(stdout: string, allowed: readonly T[], what: string): T {
  const text = stdout.trim();
  const fail = () => new StartupError(`orch did not say ${what}. Its output was: ${text || '(empty)'}`);
  const pick = (value: unknown): T | undefined => (typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined);
  try {
    const json: unknown = JSON.parse(text);
    const direct = pick(json);
    if (direct) return direct;
    if (typeof json === 'object' && json !== null) {
      for (const value of Object.values(json)) {
        const found = pick(value);
        if (found) return found;
      }
    }
    throw fail();
  } catch (e) {
    if (e instanceof StartupError) throw e;
  }
  const first = /^(\S+)/.exec(text)?.[1];
  const word = pick(first);
  if (word) return word;
  throw fail();
}

/** State of the local daemon after `enable`: `started` only when this call started it. `reason` says why it is not running (cause and fix). */
export interface DaemonOutcome {
  running: boolean;
  started: boolean;
  pid?: number;
  peerPort?: number;
  reason?: string;
}

export interface EnableResult {
  action: 'added' | 'updated' | 'unchanged';
  daemon: DaemonOutcome;
  id: string;
  command: string;
  portFile: string;
  form: DaemonForm;
  /** The staged launchers of an older release removed (or kept, `skipped`) after orch accepted the job. Absent when there were none. */
  pruned?: PruneResult;
}

/**
 * Removes the staged folders of `<configDir>/bin` (releases before decision 126; only folders named like a stamp, never through a link), then `bin` itself
 * when it is empty. Never throws; everything it could not do is in the result (`skipped`, `partial`, `foreign`, `problem`). Undefined: there was nothing.
 */
function removeStagedLaunchers(ctx: StartupContext): PruneResult | undefined {
  const configDir = resolve(ctx.configDir);
  const fs = ctx.binary?.fs;
  // No stamp is kept: an empty name matches no folder.
  const result = pruneStaged(configDir, '', fs);
  if (result.removed.length === 0 && result.skipped.length === 0 && result.foreign === undefined && result.problem === undefined) return undefined;
  if (result.problem === undefined) {
    const binDir = join(configDir, 'bin');
    try {
      (fs?.rmdirSync ?? rmdirSync)(binDir);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // Not empty (a skipped or foreign entry, reported) or already gone: expected. Anything else is said.
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT') result.problem = `cannot remove the empty folder ${binDir} (${(e as Error).message}): delete it yourself`;
    }
  }
  return result;
}

/** The form of the stored job before `enable` changes it; undefined when there is no job. */
async function storedFormBeforeEnable(ctx: StartupContext, id: string): Promise<RegisteredForm | undefined> {
  const args = ['show', id, '--json'];
  const shown = await runOrch(ctx, args);
  if (shown.code === 3) return undefined;
  if (shown.code !== 0) throw orchFailure(shown, args, 'machine startup enable');
  const command = findCommand(shown.stdout);
  if (command === undefined) {
    throw new StartupError(`orch show answered with no command field, so the job "${id}" cannot be checked before it is changed. Its output was: ${shown.stdout.trim() || '(empty)'}`);
  }
  return registeredForm(command, thisNodeOf(ctx));
}

export async function enableStartup(ctx: StartupContext): Promise<EnableResult> {
  const plan = planDaemon(ctx);
  const command = expectedCommand(ctx, plan);
  const portFile = daemonPortFile(resolve(ctx.configDir));
  const id = ctx.id ?? STARTUP_JOB_ID;
  // Read before orch is called: an outdated command makes `ensure --restart-if-changed` restart a running daemon, and that restart must not be mistaken for "down".
  const before = readDaemonState(resolve(ctx.configDir), ctx.isAlive);
  const restart = ctx.restartOnExit === false ? [] : ['--restart-on-exit'];
  // Without --restart-if-changed orch changes the stored command and leaves the running daemon alone: the later quit relaunches it through the stored command.
  const restartIfChanged = ctx.restartIfChanged === false ? [] : ['--restart-if-changed'];
  // A legacy job is migrated by a command change, which restarts the running daemon (the same port file + live pid test as orch's): the caller says what that cuts
  // BEFORE it happens. No daemon up, nothing to cut and no extra orch call.
  if (ctx.beforeLegacyRestart !== undefined && ctx.restartIfChanged !== false && before.running) {
    const stored = await storedFormBeforeEnable(ctx, id);
    if (stored === 'legacy-launcher' || stored === 'legacy-launcher-wrapper') await ctx.beforeLegacyRestart(stored);
  }
  const args = ['ensure', 'startup', id, '--command', command, ...restart, '--timeout', '0', ...restartIfChanged, '--liveness-strategy', 'portFile', '--liveness-port-file', portFile, '--json'];
  const result = await runOrch(ctx, args);
  if (result.code !== 0) throw orchFailure(result, args, 'machine startup enable');
  const action = parseOutcome(result.stdout, ['added', 'updated', 'unchanged'] as const, 'added, updated or unchanged');
  // After orch returned 0 only: until then the stored job may still name a staged launcher (orch-owner rule, packaging.md).
  const pruned = removeStagedLaunchers(ctx);
  const daemon = await ensureDaemonRunning(ctx, id, before);
  return { action, daemon, id, command, portFile, form: plan.form, ...(pruned === undefined ? {} : { pruned }) };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const runningOutcome = (state: Extract<DaemonState, { running: true }>, started: boolean): DaemonOutcome => ({ running: true, started, pid: state.pid, peerPort: state.peerPort });

/** Cause and fix when the daemon did not come up: the daemon prints its own error in a terminal, and its log keeps the rest. */
function notStartedReason(cause: string, id: string): string {
  return `${cause}. Run \`machine daemon\` in a terminal to see its error, then \`machine cli logs\` (or \`orch logs --job ${id}\`) for the log of the job; once fixed, run \`orch restart-job ${id}\` (never \`orch trigger\`: it ignores the liveness check and starts a second instance)`;
}

/**
 * A `startup` job only starts when orch starts (login), so after `enable` the daemon may be down. When it is, `orch restart-job <id>`
 * starts it (it honours the liveness check, unlike `orch trigger`), then the port file is awaited. A daemon that already runs is left alone
 * (an outdated command was already restarted by `ensure --restart-if-changed`). Never throws: the job is registered either way.
 */
async function ensureDaemonRunning(ctx: StartupContext, id: string, before: DaemonState): Promise<DaemonOutcome> {
  if (before.running) return runningOutcome(before, false);
  const configDir = resolve(ctx.configDir);
  const down: DaemonOutcome = { running: false, started: false, ...(before.problem === undefined ? {} : { reason: before.problem }) };
  if (ctx.start === false) return down;
  const waitMs = ctx.startWaitMs ?? START_WAIT_MS;
  const seconds = Math.max(1, Math.round(waitMs / 1000));
  const args = ['restart-job', id, '--json'];
  let result: OrchResult;
  try {
    result = await runOrch(ctx, args);
  } catch (e) {
    return { running: false, started: false, reason: notStartedReason(`orch could not be asked to start the job: ${(e as Error).message}`, id) };
  }
  if (result.code !== 0) {
    // Skipped by the liveness check: orch saw a live daemon (the file may have been written in between).
    const now = readDaemonState(configDir, ctx.isAlive);
    if (now.running) return runningOutcome(now, false);
    return { running: false, started: false, reason: notStartedReason(`the job is registered but orch did not start it: ${restartJobReason(result)}`, id) };
  }
  const deadline = Date.now() + waitMs;
  for (;;) {
    const state = readDaemonState(configDir, ctx.isAlive);
    if (state.running) return runningOutcome(state, true);
    if (Date.now() >= deadline) {
      const note = state.problem === undefined ? 'no daemon.port.json from a live daemon appeared' : state.problem;
      return { running: false, started: false, reason: notStartedReason(`the job is registered but the daemon did not start within ${seconds} s: ${note}`, id) };
    }
    await sleep(ctx.startPollMs ?? START_POLL_MS);
  }
}

/** What orch says when `restart-job` did not start the job: the `reason` of its JSON answer, else its own output. */
function restartJobReason(result: OrchResult): string {
  const json = parseJson(result.stdout);
  const reason = typeof json === 'object' && json !== null ? (json as { reason?: unknown }).reason : undefined;
  if (typeof reason === 'string' && reason.length > 0) return reason;
  return result.stderr.trim() || result.stdout.trim() || `exit ${result.code} with no message`;
}

/**
 * Whether a stored job is the one `enable` writes: a command of a form machine registers (strictly: the daemon subcommand, optionally
 * --config-dir) AND the liveness port file of this configuration folder. A job with the same id failing either test is not ours.
 * orch has no owner field and `ensure` compares only the flags passed, so no marker is added: a job that matches both is the same daemon anyway.
 */
export function isMachineJob(job: { command: string; portFile?: string }, ctx: StartupContext): boolean {
  const form = registeredForm(job.command, thisNodeOf(ctx));
  if (form === 'unknown') return false;
  if (form !== 'legacy-launcher-wrapper' && !/\sdaemon(?:\s+--config-dir\s+(?:"[^"]*"|'(?:[^']|'\\'')*'))?$/.test(job.command)) return false;
  return job.portFile !== undefined && samePath(job.portFile, daemonPortFile(resolve(ctx.configDir)), ctx);
}

function samePath(a: string, b: string, ctx: StartupContext): boolean {
  const norm = (p: string) => ((ctx.platform ?? process.platform) === 'win32' ? p.toLowerCase() : p).replace(/\\/g, '/');
  return norm(a) === norm(b);
}

/** The liveness port file of a job as orch answers it (`liveness.portFile`), at the top of the answer or under `job`. */
function findPortFile(json: unknown): string | undefined {
  if (typeof json !== 'object' || json === null) return undefined;
  const nested = (json as { job?: unknown }).job;
  const holder = typeof nested === 'object' && nested !== null ? nested : json;
  const portFile = (holder as { liveness?: { portFile?: unknown } | null }).liveness?.portFile;
  return typeof portFile === 'string' ? portFile : undefined;
}

export interface DisableResult {
  outcome: 'removed' | 'absent';
  id: string;
  /** A running instance of the job (the daemon and its launcher tree) was ended before the job was removed. */
  stopped: boolean;
  /** The staged launchers of an older release removed (or kept) once the job is gone: they are machine's own and unused. Absent when there were none. */
  pruned?: PruneResult;
}

/**
 * `orch kill <id>` (orch cli.ts): text only, no --json. Exit 0 with `Job "<id>" killed[ (N instances)]` or `Job "<id>" is not running` (idempotent);
 * exit 1 for an unknown job or a failure. A manual kill is not restarted by restartOnExit. `orch remove` alone removes the job but NOT its running instance.
 */
async function stopInstance(ctx: StartupContext, id: string): Promise<boolean> {
  const args = ['kill', id];
  const kept = `the startup job "${id}" was NOT removed and its daemon may still be running: fix the cause, then run \`machine startup disable\` again`;
  const result = await runOrch(ctx, args);
  if (result.code !== 0) throw new StartupError(`${orchFailure(result, args, 'machine startup disable').message}\n${kept}`);
  const text = result.stdout.trim();
  // "not running" first: its text can add "pending restart was cancelled", which is not the end of an instance.
  if (/\bis not running\b/.test(text)) return false;
  if (/\bkilled\b/.test(text)) return true;
  throw new StartupError(`orch did not say whether the job "${id}" was killed or not running. Its output was: ${text || '(empty)'}\n${kept}`);
}

export async function disableStartup(ctx: StartupContext): Promise<DisableResult> {
  const id = ctx.id ?? STARTUP_JOB_ID;
  const showArgs = ['show', id, '--json'];
  const shown = await runOrch(ctx, showArgs);
  // Exit 3 of orch show: no such job, nothing to remove.
  if (shown.code === 3) {
    // No job names a staged launcher any more: what an older release left in <configDir>/bin is unused.
    const pruned = removeStagedLaunchers(ctx);
    return { outcome: 'absent', id, stopped: false, ...(pruned === undefined ? {} : { pruned }) };
  }
  if (shown.code !== 0) throw orchFailure(shown, showArgs, 'machine startup disable');
  const command = findCommand(shown.stdout);
  if (command === undefined) {
    throw new StartupError(`orch show answered with no command field, so the job "${id}" cannot be checked before removal. Its output was: ${shown.stdout.trim() || '(empty)'}`);
  }
  if (!isMachineJob({ command, portFile: findPortFile(parseJson(shown.stdout)) }, ctx)) {
    throw new StartupError(
      `the orch job "${id}" was not created by machine (its command is: ${command}; machine's job runs its daemon with the liveness port file ${daemonPortFile(resolve(ctx.configDir))}), so it was NOT removed. If it is yours, remove it with \`orch remove ${id}\`; otherwise leave it`,
    );
  }
  // `orch remove` leaves the running instance alive: end it first, and remove the job only once that worked (nothing half done).
  const stopped = await stopInstance(ctx, id);
  const args = ['remove', id, '--if-exists'];
  const result = await runOrch(ctx, args);
  if (result.code !== 0) throw orchFailure(result, args, 'machine startup disable');
  const outcome = parseOutcome(result.stdout, ['removed', 'absent'] as const, 'removed or absent');
  // After orch removed the job only: until then the stored command may still name a staged launcher.
  const pruned = removeStagedLaunchers(ctx);
  return { outcome, id, stopped, ...(pruned === undefined ? {} : { pruned }) };
}

export interface StatusResult {
  exists: boolean;
  id: string;
  /** What `enable` would write now. */
  expected: string;
  /** Command stored in the orch job (when it exists). */
  command?: string;
  upToDate?: boolean;
  /** Form `enable` would register now. */
  expectedForm: DaemonForm;
  /** Form of the stored command (when the job exists); a legacy form is migrated by `enable`. */
  registeredForm?: RegisteredForm;
  /** Node form only: the node the stored job runs and whether that file still exists (nvm uninstall, node upgrade): when not, the job cannot start. */
  storedNode?: { path: string; exists: boolean };
  /** Other orch jobs whose liveness port file is this daemon's: two supervisors on one daemon fight over it. */
  conflicts: { id: string; command: string }[];
  /** Whether the local daemon runs (daemon.port.json and a live pid; read only, no network). */
  daemon: DaemonState;
}

/** Every orch job other than `id` with the same liveness port file as this configuration folder. */
async function portFileConflicts(ctx: StartupContext, id: string): Promise<{ id: string; command: string }[]> {
  const args = ['list', '--json'];
  const result = await runOrch(ctx, args);
  if (result.code !== 0) throw orchFailure(result, args, 'machine startup status');
  const json = parseJson(result.stdout);
  const jobs = Array.isArray(json) ? json : (json as { jobs?: unknown } | undefined)?.jobs;
  if (!Array.isArray(jobs)) {
    throw new StartupError(`orch list did not answer a list of jobs, so duplicate jobs on the port file cannot be checked. Its output was: ${result.stdout.trim() || '(empty)'}`);
  }
  const portFile = daemonPortFile(resolve(ctx.configDir));
  const found: { id: string; command: string }[] = [];
  for (const job of jobs as { id?: unknown; command?: unknown }[]) {
    if (typeof job !== 'object' || job === null || typeof job.id !== 'string' || job.id === id) continue;
    const other = findPortFile(job);
    if (other !== undefined && samePath(other, portFile, ctx)) found.push({ id: job.id, command: typeof job.command === 'string' ? job.command : '(no command)' });
  }
  return found;
}

export async function startupStatus(ctx: StartupContext): Promise<StatusResult> {
  const id = ctx.id ?? STARTUP_JOB_ID;
  const plan = planDaemon(ctx);
  const expected = expectedCommand(ctx, plan);
  const base = { id, expected, expectedForm: plan.form, daemon: readDaemonState(resolve(ctx.configDir), ctx.isAlive) };
  const args = ['show', id, '--json'];
  const result = await runOrch(ctx, args);
  // Exit 3 of orch show: no such job.
  if (result.code === 3) return { exists: false, ...base, conflicts: await portFileConflicts(ctx, id) };
  if (result.code !== 0) throw orchFailure(result, args, 'machine startup status');
  const command = findCommand(result.stdout);
  if (command === undefined) throw new StartupError(`orch show answered with no command field, so the job cannot be compared. Its output was: ${result.stdout.trim() || '(empty)'}`);
  const form = registeredForm(command, plan.source.execPath);
  const nodePath = form === 'node' ? storedProgram(command) : undefined;
  const storedNode = nodePath === undefined ? undefined : { path: nodePath, exists: (ctx.pathExists ?? existsSync)(nodePath) };
  // A job whose node file is gone is outdated even when the text is the expected one: it cannot start.
  const upToDate = command === expected && (storedNode === undefined || storedNode.exists);
  return { exists: true, ...base, conflicts: await portFileConflicts(ctx, id), command, upToDate, registeredForm: form, ...(storedNode === undefined ? {} : { storedNode }) };
}

/** The first program of a stored command, unquoted (`"C:\x\node.exe" ...` or `PATH=... '/x/node' ...`). */
function storedProgram(command: string): string | undefined {
  return leadingQuoted(withoutEnvPrefixes(command))?.value;
}

/** The `command` string at the top of the answer or inside a `job` object. */
function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

function findCommand(stdout: string): string | undefined {
  const json = parseJson(stdout);
  if (typeof json !== 'object' || json === null) return undefined;
  const top = (json as { command?: unknown }).command;
  if (typeof top === 'string') return top;
  const nested = (json as { job?: { command?: unknown } }).job?.command;
  return typeof nested === 'string' ? nested : undefined;
}
