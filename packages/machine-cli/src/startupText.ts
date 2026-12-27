import type { DaemonState } from './daemonPortFile.js';
import type { PruneResult } from './legacyLauncher.js';
import type { DaemonForm, DisableResult, EnableResult, RegisteredForm, StatusResult } from './startup.js';

// The screens of `machine startup enable | disable | status` as pure functions (no I/O): at most two lines on stdout; the facts (command, form, port file,
// launchers pruned) are returned as `details` for the log (`--verbose` shows them).

export const ORCH_INSTALL_HINT = 'if orch does not start at login, run: orch install';

const FORM_TEXT: Record<DaemonForm | RegisteredForm, string> = {
  node: 'node + bundle',
  'legacy-launcher': 'legacy: staged launcher of an older release (replaced by node + bundle at the next update, or by machine startup enable)',
  'legacy-launcher-wrapper': 'legacy: staged launcher through a wscript wrapper of an older release (replaced by node + bundle at the next update, or by machine startup enable)',
  unknown: 'unknown (not a command this version of machine writes)',
};

export interface StartupScreen {
  /** stdout. */
  text: string;
  /** One fact per line, for the log. */
  details: string[];
}

/** What was removed of the staged launchers of an older release, what was kept and why: the `[warn]` lines stay on the screen, the rest is for the log. */
function prunedLines(pruned: PruneResult | undefined, bin: string): { warns: string[]; details: string[] } {
  const none = { warns: [] as string[], details: [] as string[] };
  if (pruned === undefined) {
    return none;
  }
  const partial = pruned.partial ?? [];
  const kept = pruned.skipped.filter((s) => !partial.includes(s));
  const warns: string[] = [];
  const details: string[] = [];
  if (pruned.removed.length > 0) {
    details.push(`startup job: removed the staged launchers of an older release (no longer used): ${pruned.removed.join(', ')}`);
  }
  if (kept.length > 0) {
    details.push(`startup job: staged launchers of an older release still in use, kept until the next run: ${kept.join(', ')}`);
  }
  if (partial.length > 0) {
    warns.push(
      `[warn] staged launchers of an older release partly removed: some of their files were already removed before the failure, so they may not start (nothing uses them now); the rest is removed by the next \`machine startup enable\`: ${partial.join(', ')}`,
    );
  }
  if (pruned.foreign !== undefined) {
    details.push(`startup job: left alone in ${bin} (not a staged launcher folder of machine, delete it yourself if it is not yours to keep): ${pruned.foreign.join(', ')}`);
  }
  if (pruned.problem !== undefined) {
    warns.push(`[warn] ${pruned.problem}`);
  }
  return { warns, details };
}

/** The first line of `enable`: the job, then what happened to the daemon. */
function enableHead(r: EnableResult, start: boolean): string {
  const d = r.daemon;
  const job = `[ok] startup job "${r.id}" ${r.action}`;
  if (d.running) {
    return `${job}, ${d.started ? `daemon started (peer port ${d.peerPort})` : `daemon already running (peer port ${d.peerPort}, pid ${d.pid})`}\n`;
  }
  if (!start) {
    return `${job}, daemon not started (--no-start): \`orch restart-job ${r.id}\` starts it\n`;
  }
  // Asked to start it and it is not up: a failure, printed by the caller (cause and fix).
  return `${job}\n`;
}

/** `enable`: the outcome on one line and the orch hint on the next (`hint: false` with --json, where the caller sends it to stderr). */
export function enableScreen(r: EnableResult, start: boolean, bin: string, hint = true): StartupScreen {
  const pruned = prunedLines(r.pruned, bin);
  const reason = !start && !r.daemon.running && r.daemon.reason !== undefined ? [`[warn] ${r.daemon.reason}`] : [];
  return {
    text: `${enableHead(r, start)}${[...reason, ...pruned.warns].map((l) => `${l}\n`).join('')}${hint ? `${ORCH_INSTALL_HINT}\n` : ''}`,
    details: [
      `startup job: command ${r.command}`,
      `startup job: form ${FORM_TEXT[r.form]} (the job runs the absolute node that ran this command, Node >= 24: run \`machine startup enable\` again after removing or upgrading node)`,
      `startup job: port file ${r.portFile}`,
      ...pruned.details,
    ],
  };
}

export function disableScreen(r: DisableResult, bin: string): StartupScreen {
  const pruned = prunedLines(r.pruned, bin);
  return { text: `[ok] startup job "${r.id}" ${r.outcome}${r.stopped ? ', running daemon stopped' : ''}\n${pruned.warns.map((l) => `${l}\n`).join('')}`, details: pruned.details };
}

/** Stale port file: the daemon ran and is gone (a reboot, a crash). Two checks, no cause stated: none is known from the file alone. */
const STALE_HINT =
  '[hint] the daemon is down and left a stale port file. Two checks: `machine startup enable` registers the node that runs it (the job names an absolute node, which may have been removed); and run the job command shown by `machine startup` by hand to see its error';

/** `daemon: running (peer port N, pid P)`, or `daemon: NOT running: <what to do>` plus the problem found with the port file, if any. */
export function daemonStateText(state: DaemonState, startHint: string): string {
  if (state.running) {
    return `daemon: running (peer port ${state.peerPort}, pid ${state.pid})\n`;
  }
  const hint = state.stale ? `${STALE_HINT}\n` : '';
  return `daemon: NOT running: ${startHint}\n${state.problem === undefined ? '' : `[warn] ${state.problem}\n`}${hint}`;
}

/** `status`: the job on one line, the daemon on the next. */
export function startupStatusScreen(s: StatusResult): StartupScreen {
  if (!s.exists) {
    return {
      text: `startup job "${s.id}": absent: run \`machine startup enable\`\n${daemonStateText(s.daemon, 'start it with `machine startup enable` (at login) or `machine daemon`')}`,
      details: [`startup job: enable would register the form ${FORM_TEXT[s.expectedForm]}`],
    };
  }
  return {
    text: `startup job "${s.id}": present, ${s.upToDate ? 'up to date' : 'OUTDATED: run `machine startup enable`'}\n${daemonStateText(s.daemon, `start it with \`orch restart-job ${s.id}\` or \`machine startup enable\``)}`,
    details: [`startup job: command ${s.command}`, `startup job: registered form ${FORM_TEXT[s.registeredForm ?? 'unknown']}, expected form ${FORM_TEXT[s.expectedForm]}`],
  };
}

/** A startup message ends with what to do (after a colon, or on the next lines): the cause and the fix for `[fail]` and `Fix:`. */
export function startupCauseFix(message: string): { cause: string; fix: string } {
  const lines = message.split('\n').filter((l) => l.trim() !== '');
  if (lines.length > 1) {
    return { cause: lines[0] as string, fix: lines.slice(1).join(' ') };
  }
  const m = /^(.*): ((?:npm i |run |move |fix |remove ).*)$/.exec(message);
  if (m !== null) {
    return { cause: m[1] as string, fix: m[2] as string };
  }
  return { cause: message, fix: 'see `machine startup --help`' };
}
