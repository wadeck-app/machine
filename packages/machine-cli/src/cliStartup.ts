import { join, resolve } from 'node:path';
import { daemonControl } from './cliMeta.js';
import { daemonPortFile } from './daemonPortFile.js';
import { warnMigrationRestart } from './postUpdate.js';
import { appVersion } from './version.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { problem, usageFail } from './usageFail.js';
import { daemonStateText, disableScreen, enableScreen, ORCH_INSTALL_HINT, startupCauseFix, startupStatusScreen } from './startupText.js';
import { disableStartup, enableStartup, startupStatus, StartupError, type DaemonOutcome, type StartupContext } from './startup.js';
import { getErrorMessage } from '@wadeck-app/machine-core';

// `machine startup enable | disable | status`: thin front-end over startup.ts.

export { ORCH_INSTALL_HINT, daemonStateText };
const USAGE = 'usage: machine startup [status] | enable | disable (without a subcommand it shows the status); see `machine startup --help`';

/** Tests inject the orch stub and the daemon source through `io.startup`; there is no command line option for it. */
function startupContext(ctx: CommandContext): StartupContext {
  return {
    configDir: ctx.configDir,
    env: ctx.env,
    start: !ctx.args.noStart,
    // A person enabling over a legacy job restarts the daemon at once: say what that cuts BEFORE (stderr, so --json keeps one document on stdout).
    beforeLegacyRestart: () => warnMigrationRestart({ daemon: ctx.io.cliMeta?.postUpdate?.daemon ?? daemonControl(ctx.configDir, appVersion()), say: (line) => ctx.io.stderr(line) }),
    ...ctx.io.startup,
  };
}

/** Cause and fix when `enable` was asked to start the daemon and it is not running; undefined otherwise (--no-start never fails here). */
function daemonFailure(d: DaemonOutcome, start: boolean): string | undefined {
  return start && !d.running ? (d.reason ?? 'the daemon is not running: run `machine daemon` in a terminal to see why') : undefined;
}

/**
 * Enables the job for `machine join --auto-startup`: the text goes to `say`, the orch install line to stderr with --json
 * (so stdout stays one JSON document). Returns the error message when it failed.
 */
export async function enableAfterJoin(ctx: CommandContext, say: (text: string) => void): Promise<{ message: string; jobRegistered: boolean } | undefined> {
  try {
    const r = await enableStartup(startupContext(ctx));
    const screen = enableScreen(r, !ctx.args.noStart, join(resolve(ctx.configDir), 'bin'));
    for (const d of screen.details) ctx.out.detail(d);
    say(screen.text);
    const notStarted = daemonFailure(r.daemon, !ctx.args.noStart);
    return notStarted === undefined ? undefined : { message: notStarted, jobRegistered: true };
  } catch (e) {
    if (e instanceof StartupError) {
      return { message: getErrorMessage(e), jobRegistered: false };
    }
    throw e;
  }
}

export async function runStartupCommand(ctx: CommandContext): Promise<number> {
  const { rest, args, io, emit, fail } = ctx;
  // `machine startup` alone is the read-only question the user asks first: it shows the status.
  const sub = rest.length === 0 ? 'status' : rest[0];
  if (rest.length > 1 || (sub !== 'enable' && sub !== 'disable' && sub !== 'status')) {
    return usageFail(ctx, problem(`unknown startup argument "${rest.join(' ')}".`, 'machine startup --help', USAGE));
  }
  const bin = join(resolve(ctx.configDir), 'bin');
  try {
    const sctx = startupContext(ctx);
    if (sub === 'enable') {
      const r = await enableStartup(sctx);
      // With --json the hint goes to stderr so that stdout stays one document; the warnings of the text too.
      const screen = enableScreen(r, !args.noStart, bin, !args.json);
      for (const d of screen.details) ctx.out.detail(d);
      emit(r, screen.text);
      if (args.json) {
        for (const line of screen.text.split('\n')) if (line.startsWith('[warn]')) {
          io.stderr(`${line}\n`);
        }
        io.stderr(`${ORCH_INSTALL_HINT}\n`);
      }
      // The job is registered either way; a daemon that was asked for and is not up is a failure with its cause and fix.
      const notStarted = daemonFailure(r.daemon, !args.noStart);
      if (notStarted !== undefined) {
        const { cause, fix } = startupCauseFix(notStarted);
        return ctx.out.fail(cause, fix, EXIT.failure);
      }
      return EXIT.ok;
    }
    if (sub === 'disable') {
      const r = await disableStartup(sctx);
      const screen = disableScreen(r, bin);
      for (const d of screen.details) ctx.out.detail(d);
      emit(r, screen.text);
      return EXIT.ok;
    }
    const s = await startupStatus(sctx);
    const screen = startupStatusScreen(s);
    for (const d of screen.details) ctx.out.detail(d);
    emit(s, screen.text);
    // The node of the stored job is gone: the job cannot start (restartOnExit gives up after 10 tries). Loud, not an error, stderr in both modes.
    if (s.storedNode !== undefined && !s.storedNode.exists) {
      ctx.out.warn(`the node of the job (${s.storedNode.path}) no longer exists (removed or upgraded): the daemon cannot restart`, 'run `machine startup enable` to register the node that runs it');
    }
    // Loud but not an error: stderr in both modes, so --json stays one document on stdout (it also lists the conflicts).
    for (const c of s.conflicts) {
      ctx.out.warn(`the orch job "${c.id}" (command: ${c.command}) uses the same port file as "${s.id}" (${daemonPortFile(resolve(ctx.configDir))}): two orch jobs supervise one daemon and will fight over it`, `remove the extra one with \`orch remove ${c.id}\``);
    }
    return EXIT.ok;
  } catch (e) {
    if (e instanceof StartupError) {
      const { cause, fix } = startupCauseFix(getErrorMessage(e));
      ctx.out.detail(getErrorMessage(e));
      return ctx.out.fail(cause, fix, EXIT.failure);
    }
    throw e;
  }
}
