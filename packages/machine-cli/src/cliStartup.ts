import { join, resolve } from 'node:path';
import { daemonControl } from './cliMeta.js';
import { daemonPortFile } from './daemonPortFile.js';
import type { PruneResult } from './legacyLauncher.js';
import { warnMigrationRestart } from './postUpdate.js';
import { appVersion } from './version.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import type { DaemonState } from './daemonPortFile.js';
import { disableStartup, enableStartup, startupStatus, StartupError, type DaemonForm, type DaemonOutcome, type EnableResult, type RegisteredForm, type StartupContext } from './startup.js';

// `machine startup enable | disable | status`: thin front-end over startup.ts.

export const ORCH_INSTALL_HINT = 'if orch does not start at login, run: orch install';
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

/** What was removed of the staged launchers of an older release, what was kept and why (empty when there was nothing). */
function prunedText(pruned: PruneResult | undefined, bin: string): string {
  if (pruned === undefined) return '';
  const partial = pruned.partial ?? [];
  const kept = pruned.skipped.filter((s) => !partial.includes(s));
  const lines: string[] = [];
  if (pruned.removed.length > 0) lines.push(`removed the staged launchers of an older release (no longer used): ${pruned.removed.join(', ')}`);
  if (kept.length > 0) lines.push(`staged launchers of an older release still in use, kept until the next run: ${kept.join(', ')}`);
  if (partial.length > 0) {
    lines.push(
      `[warn] staged launchers of an older release partly removed: some of their files were already removed before the failure, so they may not start (nothing uses them now); the rest is removed by the next \`machine startup enable\`: ${partial.join(', ')}`,
    );
  }
  if (pruned.foreign !== undefined) lines.push(`left alone in ${bin} (not a staged launcher folder of machine, delete it yourself if it is not yours to keep): ${pruned.foreign.join(', ')}`);
  if (pruned.problem !== undefined) lines.push(`[warn] ${pruned.problem}`);
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

const FORM_TEXT: Record<DaemonForm | RegisteredForm, string> = {
  node: 'node + bundle',
  'legacy-launcher': 'legacy: staged launcher of an older release (replaced by node + bundle at the next update, or by machine startup enable)',
  'legacy-launcher-wrapper': 'legacy: staged launcher through a wscript wrapper of an older release (replaced by node + bundle at the next update, or by machine startup enable)',
  unknown: 'unknown (not a command this version of machine writes)',
};

/** `daemon: running (peer port N, pid P)`, or `daemon: NOT running: <what to do>` plus the problem found with the port file, if any. */
export function daemonStateText(state: DaemonState, startHint: string): string {
  if (state.running) return `daemon: running (peer port ${state.peerPort}, pid ${state.pid})\n`;
  const hint = state.stale ? `${STALE_HINT}\n` : '';
  return `daemon: NOT running: ${startHint}\n${state.problem === undefined ? '' : `[warn] ${state.problem}\n`}${hint}`;
}

/** Stale port file: the daemon ran and is gone (a reboot, a crash). Two checks, no cause stated: none is known from the file alone. */
const STALE_HINT =
  '[hint] the daemon is down and left a stale port file. Two checks: `machine startup enable` registers the node that runs it (the job names an absolute node, which may have been removed); and run the job command shown by `machine startup` by hand to see its error';

/** What `enable` says about the daemon: started now, already up, not started on request, or not started (cause and fix). */
function daemonOutcomeText(d: DaemonOutcome, id: string, start: boolean): string {
  if (d.running) return d.started ? `[ok] daemon started (peer port ${d.peerPort})\n` : `[ok] daemon already running (peer port ${d.peerPort}, pid ${d.pid})\n`;
  if (!start) return `[info] daemon not started (--no-start): it starts at the next login of orch, or now with \`orch restart-job ${id}\`${d.reason === undefined ? '' : `\n[warn] ${d.reason}`}\n`;
  // Asked to start it and it is not up: a failure, printed by the caller on stderr (daemonFailure).
  return '';
}

/** Cause and fix when `enable` was asked to start the daemon and it is not running; undefined otherwise (--no-start never fails here). */
function daemonFailure(d: DaemonOutcome, start: boolean): string | undefined {
  return start && !d.running ? (d.reason ?? 'the daemon is not running: run `machine daemon` in a terminal to see why') : undefined;
}

function enableText(r: EnableResult, start: boolean, configDir: string): string {
  const daemon = daemonOutcomeText(r.daemon, r.id, start);
  const form = `${FORM_TEXT[r.form]} (the job runs the absolute node that ran this command, Node >= 24: run \`machine startup enable\` again after removing or upgrading node)`;
  return `[ok] startup job "${r.id}" ${r.action}\ncommand: ${r.command}\nform: ${form}\n${prunedText(r.pruned, join(resolve(configDir), 'bin'))}port file: ${r.portFile}\n${daemon}`;
}

/**
 * Enables the job for `machine join --auto-startup`: the text goes to `say`, the orch install line to stderr with --json
 * (so stdout stays one JSON document). Returns the error message when it failed.
 */
export async function enableAfterJoin(ctx: CommandContext, say: (text: string) => void): Promise<{ message: string; jobRegistered: boolean } | undefined> {
  try {
    const r = await enableStartup(startupContext(ctx));
    say(enableText(r, !ctx.args.noStart, ctx.configDir) + `${ORCH_INSTALL_HINT}\n`);
    const notStarted = daemonFailure(r.daemon, !ctx.args.noStart);
    return notStarted === undefined ? undefined : { message: notStarted, jobRegistered: true };
  } catch (e) {
    if (e instanceof StartupError) return { message: e.message, jobRegistered: false };
    throw e;
  }
}

export async function runStartupCommand(ctx: CommandContext): Promise<number> {
  const { rest, args, io, emit, fail } = ctx;
  // `machine startup` alone is the read-only question the user asks first: it shows the status.
  const sub = rest.length === 0 ? 'status' : rest[0];
  if (rest.length > 1 || (sub !== 'enable' && sub !== 'disable' && sub !== 'status')) {
    return fail(`unknown startup argument "${rest.join(' ')}": ${USAGE}`, EXIT.usage);
  }
  try {
    const sctx = startupContext(ctx);
    if (sub === 'enable') {
      const r = await enableStartup(sctx);
      emit(r, enableText(r, !args.noStart, ctx.configDir) + (args.json ? '' : `${ORCH_INSTALL_HINT}\n`));
      if (args.json) {
        // One JSON document on stdout: the warning the text carries goes to stderr.
        for (const line of prunedText(r.pruned, join(resolve(ctx.configDir), 'bin')).split('\n')) if (line.startsWith('[warn]')) io.stderr(`${line}\n`);
        io.stderr(`${ORCH_INSTALL_HINT}\n`);
      }
      // The job is registered either way; a daemon that was asked for and is not up is a failure with its cause and fix.
      const notStarted = daemonFailure(r.daemon, !args.noStart);
      if (notStarted !== undefined) {
        io.stderr(`[fail] ${notStarted}\n`);
        return EXIT.failure;
      }
      return EXIT.ok;
    }
    if (sub === 'disable') {
      const r = await disableStartup(sctx);
      emit(r, `[ok] ${r.stopped ? 'running daemon stopped, ' : ''}startup job "${r.id}" ${r.outcome}\n${prunedText(r.pruned, join(resolve(ctx.configDir), 'bin'))}`);
      return EXIT.ok;
    }
    const s = await startupStatus(sctx);
    if (!s.exists) {
      emit(s, `startup job "${s.id}": absent (run machine startup enable)\nenable would register the form: ${FORM_TEXT[s.expectedForm]}\n${daemonStateText(s.daemon, 'start it with `machine startup enable` (at login) or `machine daemon`')}`);
    } else {
      const forms = `registered form: ${FORM_TEXT[s.registeredForm ?? 'unknown']}\nexpected form: ${FORM_TEXT[s.expectedForm]}\n`;
      emit(s, `startup job "${s.id}": present\ncommand: ${s.command}\n${forms}${s.upToDate ? 'up to date' : 'outdated: run machine startup enable'}\n${daemonStateText(s.daemon, `start it with \`orch restart-job ${s.id}\` or \`machine startup enable\``)}`);
    }
    // The node of the stored job is gone: the job cannot start (restartOnExit gives up after 10 tries). Loud, not an error, stderr in both modes.
    if (s.storedNode !== undefined && !s.storedNode.exists) {
      io.stderr(`[warn] the node of the job (${s.storedNode.path}) no longer exists (removed or upgraded): the daemon cannot restart. Run \`machine startup enable\` to register the node that runs it\n`);
    }
    // Loud but not an error: stderr in both modes, so --json stays one document on stdout (it also lists the conflicts).
    for (const c of s.conflicts) {
      io.stderr(
        `[warning] the orch job "${c.id}" (command: ${c.command}) uses the same port file as "${s.id}" (${daemonPortFile(resolve(ctx.configDir))}): two orch jobs supervise one daemon and will fight over it. Remove the extra one with \`orch remove ${c.id}\`\n`,
      );
    }
    return EXIT.ok;
  } catch (e) {
    if (e instanceof StartupError) return fail(e.message);
    throw e;
  }
}
