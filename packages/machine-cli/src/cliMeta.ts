import type { Activity, RestartRequest } from './restartGate.js';
import { APP_CORE_SKIP_PREFIX, registerOnStart, type RegisterOnStartOptions, type RegisterResult } from './appCoreRegistration.js';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { cliLogsCommand, cliRollbackCommand, cliUpdateCommand, cliVersionCommand } from '@wadeck-app/shared-cli/CliMetaCommands';
import { execNpm } from '@wadeck-app/shared-cli/NpmRunner';
import { devBuildRefusalMessage, isReleaseVersion } from '@wadeck-app/shared-cli/ReleaseVersion';
import { EXIT, type CommandContext } from './cliTypes.js';
import { unknownSubcommandProblem } from './cliHelp.js';
import { arityProblem, problem, usageFail } from './usageFail.js';
import { makeCommands } from './commands.js';
import { postUpdate, type PostUpdateDeps } from './postUpdate.js';
import { checkDaemonVersion, daemonVersionLines, isDaemonVersionWarning } from './daemonVersionCheck.js';
import { runSelfCheck, type SelfCheckResult } from './selfCheck.js';
import { enableStartup, OrchNotInstalledError, startupStatus, StartupError, type StartupContext } from './startup.js';
import { spawnPostUpdate } from './updater/spawnPostUpdate.js';
import { UPDATER_BUNDLE_NAME } from './updateScheduling.js';
import { writeFileAtomic } from './fsutil.js';
import { forgetLastUpdate, prepareRollback, recordUpdateFromState } from './rollbackRecord.js';
import { blockedUpdateNotice, noticeKey, NOTICE_SEEN_FILE, postUpdatePendingNotice, readUpdateStateReadOnly, updateNotice } from './updateNotice.js';
import { POST_UPDATE_PENDING_FILE } from './updater/updateRecords.js';
import { appVersion } from './version.js';
import { getErrorMessage } from '@wadeck-app/machine-core';

// `machine cli version | update | rollback | self-check | logs | post-update`: thin front-end. The update itself is the updater
// bundle (src/updater/entry.ts); the shared-cli commands do the version / update / rollback / logs plumbing.

export const PACKAGE_NAME = '@wadeck-app/machine-cli';
const USAGE = 'see `machine cli --help`';
const updateByHand = `update by hand: \`npm install -g ${PACKAGE_NAME}@latest\` (\`machine cli logs\` says what failed)`;

/** Everything that touches the world, injectable through `io.cliMeta` (tests only: there is no command line option for it). */
export interface CliMetaDeps {
  version: string;
  /** The updater bundle, next to machine.cjs. */
  updaterPath: string;
  runUpdater: (updaterPath: string, rawArgs: string[]) => Promise<void>;
  showVersion: (pkgName: string, current: string) => Promise<void>;
  showLogs: (configDir: string, opts: { follow?: boolean }) => Promise<void>;
  rollback: (pkgName: string, configDir: string) => Promise<void>;
  /** Runs `cli post-update` of the install that is on disk now (after a rollback this process still holds the replaced files). */
  spawnPostUpdate: () => Promise<{ code: number; output: string }>;
  selfCheck: () => Promise<SelfCheckResult>;
  /** Offers the admin page module to app-core now (the daemon does the same at each start). */
  register: (options: RegisterOnStartOptions) => Promise<RegisterResult>;
  postUpdate: Partial<Pick<PostUpdateDeps, 'startup' | 'daemon'>>;
}

/**
 * Shows the result of a background update on stderr (so --json stdout stays one document). Read-only: the state stays on disk for the
 * daemon's update-loop guard (which clears it at its start). A terminal state is shown once, through a marker file; 'applying' is the
 * updater's journal and is shown every time (its next run repairs it). A development build shows nothing: the state belongs to the install.
 */
export function printUpdateNotice(configDir: string, version: string, stderr: (text: string) => void, opts: { blockedShownElsewhere?: boolean } = {}): void {
  if (!isReleaseVersion(version)) {
    return;
  }
  const pending = postUpdatePendingNotice(configDir);
  if (pending) {
    stderr(`[machine] ${pending.text}\n`);
  }
  // An update that failed and waits for its retry: said at every command (the status screen has its own line), until it is installed.
  const blocked = opts.blockedShownElsewhere === true ? null : blockedUpdateNotice(configDir, version, Date.now());
  if (blocked) {
    stderr(`[machine] ${blocked.text}\n`);
  }
  const state = readUpdateStateReadOnly(configDir);
  const notice = updateNotice(state);
  if (state === null || notice === null) {
    return;
  }
  if (state.status !== 'applying') {
    const key = noticeKey(state);
    const seenFile = join(configDir, NOTICE_SEEN_FILE);
    try {
      if ((JSON.parse(readFileSync(seenFile, 'utf8')) as { key?: unknown }).key === key) {
        return;
      }
    } catch {
      // No marker yet (or an unreadable one): the notice is shown.
    }
    try {
      writeFileAtomic(seenFile, `${JSON.stringify({ key })}\n`, 0o600);
    } catch (e) {
      stderr(`[warn] cannot record that this update notice was shown (${(e as Error).message}): it will be shown again\n`);
    }
  }
  stderr(`[machine] ${notice.text}\n`);
}

/** The folder of the running bundle (the installed package folder); from the sources, the src folder. */
function packageRoot(): string {
  return dirname(fileURLToPath(import.meta.url));
}

/** The running daemon, through the same client the other commands use. */
export function daemonControl(configDir: string, version: string): PostUpdateDeps['daemon'] & { running: () => Promise<boolean> } {
  const client = createDaemonClient({ configDir, commands: makeCommands(configDir, version) });
  return {
    running: () => client.isRunning(),
    activity: async () => (await (client as unknown as { send(command: string): Promise<unknown> }).send('updateActivity')) as Activity,
    restartForUpdate: async (newVersion) => {
      const asked = (await (client as unknown as { send(command: string, payload?: unknown): Promise<unknown> }).send('restartForUpdate', { version: newVersion })) as RestartRequest;
      // A restart that is going ahead is waited for, like `quit`: the daemon reads update-state.json when it starts again, after the record the post-update writes next.
      if (asked.action === 'restart') {
        for (let i = 0; i < 100 && (await client.isRunning()); i++) await new Promise((r) => setTimeout(r, 100));
        if (await client.isRunning()) {
          throw new Error('the daemon did not stop within 10 seconds');
        }
      }
      return asked;
    },
    version: async () => ((await client.isRunning()) ? (await client.version()).version : undefined),
    quit: async () => {
      await (client as unknown as { send(command: string): Promise<unknown> }).send('quit');
      for (let i = 0; i < 100 && (await client.isRunning()); i++) await new Promise((r) => setTimeout(r, 100));
      if (await client.isRunning()) {
        throw new Error('the daemon did not stop within 10 seconds');
      }
    },
  };
}

function defaultSpawnPostUpdate(configDir: string, say: (text: string) => void): () => Promise<{ code: number; output: string }> {
  return async () => {
    let npmRoot: string;
    try {
      npmRoot = execNpm(['root', '-g'], { timeout: 10_000 }).trim();
    } catch (e) {
      say(`[fail] cannot resolve 'npm root -g': ${(e as Error).message}\n`);
      return { code: 1, output: '' };
    }
    return spawnPostUpdate({ nodeExe: process.execPath, npmRoot, configDir, env: process.env });
  };
}

function resolveDeps(ctx: CommandContext): CliMetaDeps {
  const o = ctx.io.cliMeta ?? {};
  const version = o.version ?? appVersion();
  const configDir = ctx.configDir;
  const startupCtx: StartupContext = { configDir, env: ctx.env, ...ctx.io.startup };
  const daemon = daemonControl(configDir, version);
  return {
    version,
    updaterPath: o.updaterPath ?? join(packageRoot(), UPDATER_BUNDLE_NAME),
    runUpdater: o.runUpdater ?? ((updaterPath, rawArgs) => cliUpdateCommand(updaterPath, PACKAGE_NAME, { rawArgs })),
    showVersion: o.showVersion ?? ((pkg, current) => cliVersionCommand(pkg, current)),
    showLogs: o.showLogs ?? ((dir, opts) => cliLogsCommand(dir, opts)),
    rollback: o.rollback ?? ((pkg, dir) => cliRollbackCommand(pkg, dir)),
    spawnPostUpdate: o.spawnPostUpdate ?? defaultSpawnPostUpdate(configDir, (t) => ctx.io.stderr(t)),
    register: o.register ?? registerOnStart,
    selfCheck:
      o.selfCheck ??
      (() =>
        runSelfCheck({
          version,
          configDir,
          packageRoot: packageRoot(),
          nodeVersion: process.version,
          daemonVersion: () => daemon.version(),
        })),
    postUpdate: {
      startup: o.postUpdate?.startup ?? {
        status: async () => {
          try {
            return await startupStatus(startupCtx);
          } catch (e) {
            // No orch means no startup job: not every user supervises the daemon with orch, and that must not make every update a failure.
            if (e instanceof OrchNotInstalledError) {
              return { exists: false, orchMissing: true };
            }
            throw e;
          }
        },
        // Never starts the daemon: after an update a daemon that is down was stopped on purpose. restartIfChanged false (automatic update): the stored command
        // changes and nothing is cut here, post-update then asks the daemon for its busy-aware restart (decision 122).
        enable: (opts) => enableStartup({ ...startupCtx, start: false, ...(opts?.restartIfChanged === undefined ? {} : { restartIfChanged: opts.restartIfChanged }) }),
      },
      daemon: o.postUpdate?.daemon ?? daemon,
    },
  };
}

/** Runs `fn` with MACHINE_CONFIG_DIR set to the directory in use: a child (the updater) resolves its directory from the environment only. */
async function withConfigDirEnv<T>(configDir: string, fn: () => Promise<T>): Promise<T> {
  const previous = process.env.MACHINE_CONFIG_DIR;
  process.env.MACHINE_CONFIG_DIR = configDir;
  try {
    return await fn();
  } finally {
    if (previous === undefined) {
      delete process.env.MACHINE_CONFIG_DIR;
    } else {
      process.env.MACHINE_CONFIG_DIR = previous;
    }
  }
}

/** True inside a command a peer sent: the daemon sets MACHINE_CALLER_ID for it, and the updater and post-update inherit it. */
function isRemoteRun(ctx: CommandContext): boolean {
  return ctx.env.MACHINE_CALLER_ID !== undefined;
}

export async function runCliMeta(ctx: CommandContext): Promise<number> {
  const { rest, args, io, emit, fail, configDir } = ctx;
  // `machine cli` alone (decision 66) is the read-only question: which version is installed and which is the latest.
  const bare = rest.length === 0;
  const [sub = 'version', ...extra] = rest;
  if (!['version', 'update', 'rollback', 'self-check', 'logs', 'post-update', 'register'].includes(sub)) {
    return usageFail(ctx, unknownSubcommandProblem('cli', sub));
  }
  if (extra.length > 0) {
    return usageFail(ctx, arityProblem(`cli ${sub}`, '', undefined, extra[0], USAGE));
  }
  if (args.quiet && sub !== 'self-check') {
    return usageFail(ctx, problem('--quiet only applies to `machine cli self-check`.', 'machine cli self-check --quiet'));
  }
  if (args.follow && sub !== 'logs') {
    return usageFail(ctx, problem('--follow only applies to `machine cli logs`.', 'machine cli logs --follow'));
  }
  if (args.forceRegister && sub !== 'register') {
    return usageFail(ctx, problem('--force-register only applies to `machine cli register`.', 'machine cli register --force-register'));
  }

  const deps = resolveDeps(ctx);
  const devRefusal = (): number | undefined => {
    if (isReleaseVersion(deps.version)) {
      return undefined;
    }
    ctx.out.detail(devBuildRefusalMessage('machine', deps.version));
    return ctx.out.fail(`dev build ${deps.version}: refusing to update the global install of machine.`, 'machine cli update (run it with the installed binary, not with this build)', EXIT.failure);
  };

  try {
    switch (sub) {
      case 'version':
        await deps.showVersion(PACKAGE_NAME, deps.version);
        // The installed version is not the one the daemon executes: ask the running daemon (local port), warn loudly when it differs.
        for (const line of daemonVersionLines(await checkDaemonVersion({ installed: deps.version, daemonVersion: () => (deps.postUpdate.daemon as PostUpdateDeps['daemon']).version() }))) {
          if (isDaemonVersionWarning(line)) {
            io.stderr(`${line}\n`);
          } else {
            io.stdout(`${line}\n`);
          }
        }
        if (bare) {
          io.stdout('more: machine cli --help (update, rollback, logs, self-check, ...)\n');
        }
        return EXIT.ok;
      case 'register': {
        // Explicit request: no development-build skip here, the user asked for it. Every outcome of registerOnStart is a log line.
        const lines: string[] = [];
        const skipped: string[] = [];
        const result = await deps.register({
          packageRoot: packageRoot(),
          machineConfigDir: configDir,
          moduleStamp: deps.version,
          forceRegister: args.forceRegister,
          log: (line) => (line.startsWith(APP_CORE_SKIP_PREFIX) ? skipped : lines).push(`${line}\n`),
        });
        // Asked for, not done: exit 1 with the cause and one fix (the cause is in the message, so the log lines stay out of stdout).
        if (result.outcome === 'failed' || result.outcome === 'not-installed') {
          const cause = (result.detail ?? 'no cause reported').replace(/[.\s]+$/, '');
          return ctx.out.fail(result.outcome === 'not-installed' ? `${cause}, so the admin page cannot be offered` : `registration with app-core failed: ${cause}`, result.outcome === 'not-installed' ? 'install app-core, then run `machine cli register`' : 'fix the cause above, then run `machine cli register`', EXIT.failure);
        }
        // A skip is a warning, not a result: stderr, exit 0.
        if (skipped.length > 0) {
          io.stderr(skipped.join(''));
        }
        emit({ version: deps.version, ...(skipped.length > 0 ? { skipped: skipped.map((l) => l.trimEnd()) } : {}), log: lines.map((l) => l.trimEnd()) }, lines.join(''));
        return EXIT.ok;
      }
      case 'logs':
        await deps.showLogs(configDir, { follow: args.follow });
        return EXIT.ok;
      case 'update': {
        // Before anything else: a repo-built bundle is older than every published version, so the updater would run `npm install -g`
        // over the real install. The updater refuses too.
        const refused = devRefusal();
        if (refused !== undefined) {
          return refused;
        }
        if (!existsSync(deps.updaterPath)) {
          return ctx.out.fail(`updater not found: ${deps.updaterPath}`, `this is not an installed release: run \`npm install -g ${PACKAGE_NAME}\``, EXIT.failure);
        }
        io.stderr(
          isRemoteRun(ctx)
            ? '[warn] run by a peer: the update restarts the daemon once the running remote commands have ended\n'
            : '[warn] the update restarts the daemon (startup job): a remote command still running is cut\n',
        );
        ctx.out.detail(`update state: ${join(configDir, 'update-state.json')}`);
        // The shared updater command reports a failing updater through process.exitCode and returns (bin.ts would overwrite it with this command's code):
        // read it back for this run only, and exit with it.
        const outerExitCode = process.exitCode;
        process.exitCode = undefined;
        let updaterCode: number | string | undefined;
        try {
          await withConfigDirEnv(configDir, () => deps.runUpdater(deps.updaterPath, args.force ? ['--force'] : []));
          updaterCode = process.exitCode;
        } catch (e) {
          return ctx.out.fail((e as Error).message, updateByHand, EXIT.failure);
        } finally {
          process.exitCode = outerExitCode;
        }
        if (updaterCode !== undefined && Number(updaterCode) !== 0) {
          return ctx.out.fail(`the updater exited with code ${String(updaterCode)} (its output is above)`, updateByHand, Number(updaterCode));
        }
        return EXIT.ok;
      }
      case 'rollback': {
        const refused = devRefusal();
        if (refused !== undefined) {
          return refused;
        }
        io.stderr('[warn] the rollback restarts the daemon (startup job): a remote command still running is cut\n');
        // The daemon consumes update-state.json at its start: it comes back from the durable record of the last update, or this fails with the fix.
        const prepared = prepareRollback(configDir, deps.version);
        if (prepared.note !== undefined) {
          io.stderr(`[machine] ${prepared.note}\n`);
        }
        try {
          await deps.rollback(PACKAGE_NAME, configDir);
        } catch (e) {
          // A failed reinstall must not leave a state the daemon would take for a fresh update; the record stays for the retry.
          if (prepared.restored) {
            rmSync(join(configDir, 'update-state.json'), { force: true });
          }
          throw e;
        }
        forgetLastUpdate(configDir);
        const post = await deps.spawnPostUpdate();
        if (post.output.length > 0) {
          io.stderr(post.output.endsWith('\n') ? post.output : `${post.output}\n`);
        }
        if (post.code !== 0) {
          return ctx.out.fail('the previous version is installed, but post-update failed: the startup job or the running daemon may still use the newer one', 'fix the cause above, then run `machine cli post-update`', EXIT.failure);
        }
        return EXIT.ok;
      }
      case 'self-check': {
        const r = await deps.selfCheck();
        // A warning passed: it never makes the self-check fail, and --quiet still shows it (it names a fix). The checks that passed are ONE line; their names are for the log.
        const passed = r.checks.filter((c) => c.ok && c.warn !== true);
        ctx.out.detail(`self-check passed: ${passed.map((c) => c.name).join(', ')}`);
        const count = passed.length === 0 || args.quiet ? '' : `[ok] ${passed.length} ${passed.length === 1 ? 'check' : 'checks'} passed\n`;
        const problems = r.checks.filter((c) => !c.ok || c.warn === true);
        emit(r, count + problems.map((c) => (c.warn === true ? `[warn] ${c.name}: ${c.detail ?? ''}\n` : `[fail] ${c.name}: ${c.detail ?? 'failed'}\n`)).join(''));
        return r.ok ? EXIT.ok : EXIT.failure;
      }
      default: {
        // post-update: the new install, after an update or a rollback.
        const lines: string[] = [];
        // Started by the daemon's own 30 minute check (and not forced by a person), or run by a peer (an immediate restart would cut the run that carries the
        // answer, MACH-345): the restart waits for the held requests and running commands.
        const automatic = isRemoteRun(ctx) || (ctx.env.MACHINE_UPDATER_FROM_DAEMON === '1' && ctx.env.UPDATER_FORCE !== '1');
        const result = await postUpdate({ newVersion: deps.version, automatic, ...(deps.postUpdate as Pick<PostUpdateDeps, 'startup' | 'daemon'>), say: (line) => lines.push(line) });
        // The restart above makes the daemon consume update-state.json: an update by an older updater must leave its record first.
        try {
          const recorded = recordUpdateFromState(configDir, readUpdateStateReadOnly(configDir), deps.version);
          if (recorded.reason !== undefined) {
            io.stderr(`[warn] ${recorded.reason}\n`);
          }
        } catch (e) {
          io.stderr(`[warn] cannot record the last update for \`machine cli rollback\`: ${(e as Error).message}\n`);
        }
        // Done: the record of a post-update that failed in a background run is obsolete.
        rmSync(join(configDir, POST_UPDATE_PENDING_FILE), { force: true });
        emit({ ...result, newVersion: deps.version }, lines.join(''));
        return EXIT.ok;
      }
    }
  } catch (e) {
    if (e instanceof StartupError) {
      return fail(getErrorMessage(e));
    }
    return fail((e as Error).message);
  }
}
