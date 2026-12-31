import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { EXIT, type CommandContext } from './cliTypes.js';
import { LogSettingsError, readLogSettings } from './log/logSettings.js';
import { COMMAND_MAX, refusalOf } from './distributePrecheck.js';
import { readStdinPayload } from './stdinSource.js';
import { DistributeSettingsError, readDistributeSettings } from './distributeSettings.js';
import type { DistributePort, LogResult } from './distributeTypes.js';
import type { DivergentSince } from './log/logStores.js';
import { arityProblem, problem, usageFail } from './usageFail.js';
import { actorNameProblem, getErrorMessage } from '@wadeck-app/machine-core';
import type { ActorStatus } from './log/actorHost.js';

// `machine distribute ...`: the commands of the ordered log (wrapper-contract.md): a command is submitted to the daemon, accepted by the network, then applied in
// the same order on every machine. Verbs:
//   distribute [--stdin] -- <command words...>   replicate an alias command (topic `cmd`, D-LOG-12): every machine expands it with its own aliases and runs it if its allow list lets the proposer.
//                                                Submit, wait up to `waitSeconds` (distribute-settings.json) for the result. Exit 0 done or still pending (queued), 1 failed, 2 usage
//   distribute result <id>                       the state of one command. Exit 0 done or pending, 1 failed
//   distribute status [--acknowledge]            caught up or behind by n, the divergent marker (this machine failed a command for good), the queues of the actors and the last ignored messages; --acknowledge clears the marker after the admin repaired the tool state
//   distribute --actor <name> [--stdin] -- <command words...>   the command is a message to the actor <name> of every machine (queued there, never run in a shell)
//   distribute --actor <name> --attach <file>... -- <command words...>   the message carries the files (attachments.md): every machine gets a local copy
//   distribute retry|skip <actor> <id>           deliver again, or drop, the blocked head of the queue of an actor of THIS machine
// `--json`: one document {id, state, reason?, fix?, index?}.

const FORM = '[--stdin] [--actor <name> [--attach <file>]...] -- <command words...> |result <id> | status [--acknowledge] | retry <actor> <id> | skip <actor> <id>';
const DAEMON_FIX = 'machine daemon';

const entryText = (r: LogResult): string => (r.index === undefined ? '' : ` (entry ${r.index})`);

/** `code ok, exit 0, 42 ms, started <ISO>` (only what the applier reported), with a newline; empty when nothing was reported. */
function detailText(r: LogResult): string {
  const parts = [r.code === undefined ? '' : `code ${r.code}`, r.exit === undefined ? '' : `exit ${r.exit}`, r.durationMs === undefined ? '' : `${r.durationMs} ms`, r.startedAt === undefined ? '' : `started ${r.startedAt}`].filter((p) => p !== '');
  return parts.length === 0 ? '' : `${parts.join(', ')}\n`;
}

// violations-suppress: shared/no-out-of-repo-path example Windows command line in a comment, no path is used
// a long quoted command line becomes its script and verb ("C:\x y\node.exe C:\t\cmd.js apply --stdin ..." -> "cmd.js apply")
function shortCommand(quoted: string): string {
  const words = quoted.split(' ');
  const at = Math.max(0, words.map((w) => /[\\/]/.test(w)).lastIndexOf(true));
  const verbs = words.slice(at + 1).filter((w, i, all) => all.slice(0, i + 1).every((x) => !x.startsWith('-'))).slice(0, 2);
  return [words[at]!.split(/[\\/]/).pop(), ...verbs].join(' ');
}

// one line: the applier error without its inner "Fix:" (the full reason stays in `result <id>` and `--json`), bounded
function shortCause(cause: string): string {
  const short = cause.replace(/"([^"]{60,})"/g, (_m, q: string) => `"${shortCommand(q)}"`).replace(/\.?\s*Fix:[\s\S]*$/, '');
  return short.length > 160 ? `${short.slice(0, 157)}...` : short;
}

const warnDivergent = (ctx: CommandContext, d: DivergentSince): void => ctx.out.warn(`this machine is DIVERGENT since entry ${d.index}: ${shortCause(d.cause)}`, d.fix);

/** One queue as the operator reads it: what waits, why, and the commands that unblock it. */
function queueText(a: ActorStatus): string {
  if (a.error !== undefined) {
    return `actor ${a.actor}: unreadable queue: ${a.error}\n`;
  }
  if (a.head === undefined) {
    return `actor ${a.actor}: empty\n`;
  }
  const why = a.block !== undefined ? ` (${a.block.code}): ${a.block.reason}` : a.unavailableReason !== undefined ? `: ${a.unavailableReason}` : '';
  // a queue blocked by a missing definition or allow entry is delivered by itself once signed: only skip applies
  const retry = a.block?.code === 'failed' || a.block?.code === 'attempts-exhausted' ? `  retry: machine distribute retry ${a.actor} ${a.head.id}\n` : '';
  const skip = a.phase === 'blocked' || a.phase === 'unavailable' ? `  drop it: machine distribute skip ${a.actor} ${a.head.id}\n` : '';
  return `actor ${a.actor}: ${a.queued} queued, head ${a.head.id} ${a.phase}${why}\n${retry}${skip}`;
}

async function runOperate(ctx: CommandContext, port: DistributePort, kind: 'retry' | 'skip', actor: string | undefined, id: string | undefined, extra: string | undefined): Promise<number> {
  if (actor === undefined || id === undefined) {
    return usageFail(ctx, problem(`\`machine distribute ${kind}\` needs the actor and the id of its head message.`, `machine distribute ${kind} <actor> <id>`, 'both are listed by `machine distribute status`'));
  }
  if (extra !== undefined) {
    return usageFail(ctx, arityProblem(`distribute ${kind}`, '<actor> <id>', undefined, extra));
  }
  try {
    const actors = await port.actors(ctx.configDir, { kind, actor, id });
    ctx.out.result({ actors }, `${kind === 'retry' ? 'retried' : 'skipped'} ${id} of actor ${actor}\n${actors.map(queueText).join('')}`);
    return EXIT.ok;
  } catch (e) {
    return ctx.out.fail(getErrorMessage(e), port.daemonRunning(ctx.configDir) ? 'machine distribute status' : DAEMON_FIX, EXIT.failure);
  }
}

/** `distribute status [--acknowledge]`: how far the apply is, the divergent marker; --acknowledge clears the marker (the daemon audits it). */
async function runStatus(ctx: CommandContext, port: DistributePort): Promise<number> {
  const fix = port.daemonRunning(ctx.configDir) ? 'machine status' : DAEMON_FIX;
  try {
    if (ctx.args.acknowledge === true) {
      const cleared = await port.acknowledge(ctx.configDir);
      ctx.out.result({ cleared: cleared ?? null }, cleared === undefined ? 'not divergent: nothing to clear\n' : `divergent marker (since entry ${cleared.index}) cleared and audited. This machine is not checked again: it stays divergent if the tool state was not repaired\n`);
      return EXIT.ok;
    }
    const s = await port.status(ctx.configDir);
    const behind = s.decided - s.applied;
    if (s.divergentSince !== undefined) {
      warnDivergent(ctx, s.divergentSince);
    }
    const actors = await port.actors(ctx.configDir);
    const ignored = (s.ignored ?? []).map((i) => `ignored (entry ${i.index}) ${i.id}: ${i.reason}\n`).join('');
    // only a queue with messages can wait for a file; a daemon without attachments has none waiting
    let waiting: Array<{ id: string; actor: string; missing: string[] }> = [];
    if (actors.some((a) => a.queued !== 0)) {
      try {
        waiting = (await port.blobStatus(ctx.configDir)).waiting;
      } catch (e) {
        ctx.out.warn(`the files that queued messages wait for are not known: ${getErrorMessage(e)}`, 'machine cli update, then restart the daemon (orch restart-job machine)');
      }
    }
    const files = [...waiting.map((w) => `waiting for files: ${w.id} (actor ${w.actor}): ${w.missing.join(', ')}\n`), ...(s.lost ?? []).map((l) => `lost (entry ${l.index}) ${l.id}: ${l.reason}\n`)].join('');
    ctx.out.result({ ...s, ...(actors.length === 0 ? {} : { actors }), ...(waiting.length === 0 ? {} : { waiting }) }, `${behind > 0 ? `behind by ${behind} (applied ${s.applied} of ${s.decided})` : `caught up (entry ${s.applied})`}\n${s.divergentSince === undefined ? 'not divergent' : `divergent since entry ${s.divergentSince.index}`}\n${s.lastNote === undefined ? '' : `note (entry ${s.lastNote.index}): ${s.lastNote.note}\n`}${actors.map(queueText).join('')}${files}${ignored}`);
    return EXIT.ok;
  } catch (e) {
    return ctx.out.fail(`the status of the ordered log cannot be read: ${(e as Error).message}`, fix, EXIT.failure);
  }
}

/** Prints one result and returns its exit code. `queuedHint`: the line that says how to check a command that is still pending. */
function printResult(ctx: CommandContext, id: string, r: LogResult, queuedHint: boolean): number {
  if (r.divergent !== undefined) {
    warnDivergent(ctx, r.divergent);
  }
  const doc = { id, state: r.state, ...(r.kind !== undefined ? { kind: r.kind } : {}), ...(r.reason !== undefined ? { reason: r.reason } : {}), ...(r.fix !== undefined ? { fix: r.fix } : {}), ...(r.note !== undefined ? { note: r.note } : {}), ...(r.index !== undefined ? { index: r.index } : {}), ...(r.code !== undefined ? { code: r.code } : {}), ...(r.exit !== undefined ? { exit: r.exit } : {}), ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}), ...(r.startedAt !== undefined ? { startedAt: r.startedAt } : {}) };
  const detail = detailText(r);
  if (r.state === 'done') {
    // refused: the tool's own rule said no on this machine, the same on every machine: not a failure
    ctx.out.result(doc, r.kind === 'refused' ? `done${entryText(r)}: refused by the tool: ${r.reason ?? 'no reason given'}\n${detail}` : r.kind === 'ignored' ? `done${entryText(r)}: ignored: ${r.reason ?? 'no reason given'}\n` : `done${entryText(r)}\n${r.note === undefined ? '' : `note: ${r.note}\n`}${detail}`);
    return EXIT.ok;
  }
  if (r.state === 'pending') {
    const why = r.reason ?? 'not accepted by the network yet';
    ctx.out.result(doc, queuedHint ? `pending: ${why}\nqueued as ${id}; check with: machine distribute result ${id}\n` : `pending: ${why}\n`);
    return EXIT.ok;
  }
  if (ctx.args.json) {
    ctx.io.stdout(`${JSON.stringify(doc, null, 2)}\n`);
  }
  return ctx.out.fail(`${r.reason ?? 'the command failed'}${detail === '' ? '' : ` (${detail.trimEnd()})`}`, r.fix ?? `machine distribute result ${id}`, EXIT.failure);
}

function precheckRefusal(ctx: CommandContext, port: DistributePort, text: string, actor: string | undefined): number | undefined {
  // D-LOG-14: what the other machines said they allow this one, no network. A machine that would refuse stops the submit; one that sent nothing is only a warning
  // (the apply side of each machine checks anyway).
  let predicted;
  try {
    predicted = port.precheck(ctx.configDir, text, actor);
  } catch (e) {
    return ctx.out.fail((e as Error).message, 'fix the file named above, then run the command again', EXIT.failure);
  }
  const refusal = refusalOf(predicted, text, actor);
  if (refusal !== undefined) {
    if (actor === undefined) {
      return ctx.out.fail(refusal.message, refusal.fix, EXIT.failure);
    }
    ctx.out.warn(refusal.message, refusal.fix);
  }
  if (predicted.unknown.length > 0) {
    ctx.out.warn(`not checked on ${predicted.unknown.join(', ')}: no allow list received from ${predicted.unknown.length === 1 ? 'it' : 'them'} yet, so the command may be refused there`, `${predicted.unknown.length === 1 ? 'its' : 'their'} daemon sends it when it starts or when its allow list changes (machine daemon); the command is submitted anyway and each machine checks it again`);
  }
  return undefined;
}

/** Submits one command, waits up to `waitSeconds` for the result and prints it. */
async function submitAndWait(ctx: CommandContext, port: DistributePort, args: { text: string; stdin?: string; actor?: string; attachments?: Array<{ path: string }> }): Promise<number> {
  let settings;
  try {
    settings = readDistributeSettings(ctx.configDir);
  } catch (e) {
    if (e instanceof DistributeSettingsError) {
      return ctx.out.fail(getErrorMessage(e), `edit or delete the settings file named above`, EXIT.failure);
    }
    throw e;
  }
  if (!port.daemonRunning(ctx.configDir)) {
    return ctx.out.fail('the daemon is not running: it accepts the commands and applies them in order, so nothing was submitted.', DAEMON_FIX, EXIT.failure);
  }
  if (args.actor !== undefined) {
    // a daemon from before actors would ignore the field and submit the text as a shell command: ask it for its queues first
    try {
      await port.actors(ctx.configDir);
    } catch (e) {
      return ctx.out.fail(`nothing was submitted: ${getErrorMessage(e)}`, 'restart the daemon (orch restart-job machine), then run the command again', EXIT.failure);
    }
  }
  if (args.attachments !== undefined) {
    // a daemon without attachments would ignore the field and deliver the message without its files
    try {
      await port.blobStatus(ctx.configDir);
    } catch (e) {
      return ctx.out.fail(`nothing was submitted: ${getErrorMessage(e)}`, 'machine cli update, then restart the daemon (orch restart-job machine), then run the command again', EXIT.failure);
    }
  }
  const refused = precheckRefusal(ctx, port, args.text, args.actor);
  if (refused !== undefined) {
    return refused;
  }
  let id: string;
  try {
    const answer = await port.submit(ctx.configDir, args);
    if (!answer.ok) {
      return ctx.out.fail(`the daemon did not accept the command: ${answer.message}`, answer.fix, EXIT.failure);
    }
    id = answer.id;
  } catch (e) {
    return ctx.out.fail(`the daemon did not accept the command: ${getErrorMessage(e)}`, `${DAEMON_FIX} (check it runs), then retry`, EXIT.failure);
  }
  return waitAndPrint(ctx, port, id, settings.waitSeconds);
}

/**
 * Waits for this machine to apply `id`, at most `waitSeconds`: each held watch is answered by a change of the call (the own outcome of this machine is one), the local state is
 * read after it. At the end of the wait the held watch is released. No polling.
 */
async function waitAndPrint(ctx: CommandContext, port: DistributePort, id: string, waitSeconds: number): Promise<number> {
  const watcher = randomUUID();
  const unreadable = (cause: string, fix = `machine distribute result ${id}`): number => ctx.out.fail(`the command was submitted as ${id} but its result cannot be read: ${cause}`, fix, EXIT.failure);
  let over = waitSeconds === 0;
  const cancel = over
    ? undefined
    : port.after(waitSeconds * 1000, () => {
        over = true;
        port.release(ctx.configDir, watcher).catch((e: unknown) => ctx.out.warn(`the wait cannot be ended now, it ends at the next change of ${id}: ${getErrorMessage(e)}`, `stop with Ctrl+C, then: machine distribute result ${id}`));
      });
  try {
    let revision = 0;
    for (;;) {
      const r = await port.result(ctx.configDir, id);
      if (r.state !== 'pending' || over) {
        return printResult(ctx, id, r, true);
      }
      const w = await port.watch(ctx.configDir, id, revision, watcher);
      if (!w.ok) {
        return unreadable(w.message, w.fix);
      }
      revision = w.revision;
      // a final call changes no more: read once and stop
      over ||= w.final;
    }
  } catch (e) {
    return unreadable(getErrorMessage(e));
  } finally {
    cancel?.();
  }
}

// The replicated command (D-LOG-12): an alias command (`<@queue> push build.done`) or a plain one; the text is what the admin signed as an allow entry (typed values, never a path); the body is the standard input.
const RUN_FIX = 'machine distribute -- <command>';

async function runCommandText(ctx: CommandContext, port: DistributePort): Promise<number> {
  // the words after `--` (they may look like options of machine)
  const text = ctx.args.passthrough.join(' ');
  if (text.length > COMMAND_MAX || !/^[\x20-\x7e]+$/.test(text)) {
    return usageFail(ctx, problem(`the command must be 1 to ${COMMAND_MAX} printable ASCII characters: every machine would refuse it. Nothing was submitted.`, RUN_FIX, 'put the data in the body (--stdin), or a reference (an id) in the text'));
  }
  const actor = ctx.args.actor;
  if (actor !== undefined && actorNameProblem(actor) !== undefined) {
    return usageFail(ctx, problem(`--actor: ${actorNameProblem(actor)}. Nothing was submitted.`, 'machine distribute --actor <name> -- <command>'));
  }
  const attach = ctx.args.attach;
  if (attach !== undefined && actor === undefined) {
    return usageFail(ctx, problem('--attach sends a file to an actor, not to a command: add --actor. Nothing was submitted.', 'machine distribute --actor <name> --attach <file> -- <command>'));
  }
  const args: { text: string; stdin?: string; actor?: string; attachments?: Array<{ path: string }> } = { text, ...(actor === undefined ? {} : { actor }) };
  if (ctx.args.sendStdin === true) {
    const read = await readStdinPayload('-', ctx.io);
    if (!read.ok) {
      return usageFail(ctx, problem(read.message, read.kind === 'usage' ? read.fix : RUN_FIX, read.kind === 'usage' ? read.detail : undefined));
    }
    let body: string;
    try {
      body = new TextDecoder('utf-8', { fatal: true }).decode(read.payload);
    } catch {
      return usageFail(ctx, problem('the standard input is not valid UTF-8 text: the body of a replicated command is carried as JSON text. Nothing was submitted.', 'send text (JSON, UTF-8), or a reference (an id) to the data'));
    }
    args.stdin = body;
  }
  let max: number;
  try {
    max = readLogSettings(ctx.configDir).maxCommandBytes;
  } catch (e) {
    if (e instanceof LogSettingsError) {
      return ctx.out.fail(getErrorMessage(e), 'fix or delete the settings file named above', EXIT.failure);
    }
    throw e;
  }
  const size = Buffer.byteLength(JSON.stringify(args));
  if (size > max) {
    return usageFail(ctx, problem(`the command is ${size} bytes, the limit is ${max} (log.maxCommandBytes of log-settings.json, counted as JSON). Nothing was submitted.`, 'send a reference (an id) and keep the data outside the log, or raise maxCommandBytes (229376 at most) in log-settings.json on this machine'));
  }
  if (attach !== undefined) {
    // the daemon runs elsewhere: it gets absolute paths. It checks the files and the size of the descriptors
    args.attachments = attach.map((path) => ({ path: resolve(path) }));
  }
  return submitAndWait(ctx, port, args);
}

export async function runDistribute(ctx: CommandContext, port: DistributePort): Promise<number> {
  const [verb, sub, ...words] = ctx.rest;
  // a command goes after `--`; a verb takes no `--`
  if ((ctx.args.passthrough ?? []).length > 0) {
    if (verb !== undefined) {
      return usageFail(ctx, problem(`"--" introduces a command to replicate; \`machine distribute ${verb}\` takes none.`, RUN_FIX, `usage: machine distribute ${FORM}`));
    }
    return runCommandText(ctx, port);
  }
  if (verb === undefined) {
    return usageFail(ctx, problem('`machine distribute` needs a command after "--", or the verb `result`.', RUN_FIX, `usage: machine distribute ${FORM}`));
  }
  if (ctx.args.acknowledge === true && verb !== 'status') {
    return usageFail(ctx, problem('`--acknowledge` clears the divergent marker: it belongs to `machine distribute status`.', 'machine distribute status --acknowledge', `usage: machine distribute ${FORM}`));
  }
  if (verb === 'status') {
    if (sub !== undefined) {
      return usageFail(ctx, arityProblem('distribute status', '', undefined, sub));
    }
    return runStatus(ctx, port);
  }
  if (verb === 'retry' || verb === 'skip') {
    return runOperate(ctx, port, verb, sub, words[0], words[1]);
  }
  if (verb === 'result') {
    if (sub === undefined) {
      return usageFail(ctx, problem('`machine distribute result` needs the id of a command.', 'machine distribute result <id>', 'the id is printed by `machine distribute -- <command>` when the command is still pending'));
    }
    if (words.length > 0) {
      return usageFail(ctx, arityProblem('distribute result', '<id>', undefined, words[0]));
    }
    let r: LogResult;
    try {
      r = await port.result(ctx.configDir, sub);
    } catch (e) {
      return ctx.out.fail(`the result of ${sub} cannot be read: ${(e as Error).message}`, port.daemonRunning(ctx.configDir) ? 'check the id (machine distribute result <id>)' : DAEMON_FIX, EXIT.failure);
    }
    return printResult(ctx, sub, r, false);
  }
  return usageFail(ctx, problem(`unknown distribute verb "${verb}" (a command to replicate goes after "--").`, RUN_FIX, `usage: machine distribute ${FORM}`));
}
