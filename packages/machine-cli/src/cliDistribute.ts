import { readFileSync } from 'node:fs';
import { TOPIC_PATTERN } from '@wadeck-app/machine-core';
import { APPLIER_FORM, runApplier } from './cliDistributeAppliers.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { LogSettingsError, readLogSettings } from './log/logSettings.js';
import { CMD_TOPIC } from './log/logService.js';
import { readStdinPayload } from './stdinSource.js';
import { DistributeSettingsError, readDistributeSettings } from './distributeSettings.js';
import type { DistributePort, LogResult } from './distributeTypes.js';
import { NotesStateError, readNotes, validateNoteText } from './notesApplier.js';
import { arityProblem, problem, usageFail } from './usageFail.js';
import { TALLY_TOPIC, TallyStateError, readTally, validateTallyArgs } from './tallyApplier.js';

// `machine distribute ...`: the commands of the ordered log (wrapper-contract.md): a command is submitted to the daemon, accepted by the network, then applied in
// the same order on every machine. First verbs, on the demo state of notesApplier.ts:
//   distribute note add <text>   submit, wait up to `waitSeconds` (distribute-settings.json) for the result. Exit 0 done or still pending (queued), 1 failed, 2 usage
//   distribute note list         the notes of THIS machine (local file, no daemon)
//   distribute tally incr [--by n] | reset | show   second demo tool (tallyApplier.ts); show reads the local file
//   distribute submit --topic <t> --args-file <f>   the generic verb for a real tool (tool-applier-contract.md); args = JSON object <= 16 KiB
//   distribute [--stdin] -- <command words...>   replicate an alias command (topic `cmd`, D-LOG-12): every machine expands it with its own aliases and runs it if its allow list lets the proposer
//   distribute applier add|list|remove|check   the local log-appliers.json (cliDistributeAppliers.ts), no daemon
//   distribute result <id>       the state of one command. Exit 0 done or pending, 1 failed
// `--json`: one document {id, state, reason?, fix?, index?} (list: {appliedUpTo, notes}).

const FORM = `note add <text> | note list | tally incr [--by n] | tally reset | tally show | submit --topic <t> --args-file <f> | [--stdin] -- <command words...> | result <id> | ${APPLIER_FORM}`;
const DAEMON_FIX = 'machine daemon';

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

const entryText = (r: LogResult): string => (r.index === undefined ? '' : ` (entry ${r.index})`);

/** Prints one result and returns its exit code. `queuedHint`: the line that says how to check a command that is still pending. */
function printResult(ctx: CommandContext, id: string, r: LogResult, queuedHint: boolean): number {
  const doc = { id, state: r.state, ...(r.kind !== undefined ? { kind: r.kind } : {}), ...(r.reason !== undefined ? { reason: r.reason } : {}), ...(r.fix !== undefined ? { fix: r.fix } : {}), ...(r.index !== undefined ? { index: r.index } : {}) };
  if (r.state === 'done') {
    // refused: the tool's own rule said no on this machine, the same on every machine: not a failure
    ctx.out.result(doc, r.kind === 'refused' ? `done${entryText(r)}: refused by the tool: ${r.reason ?? 'no reason given'}\n` : `done${entryText(r)}\n`);
    return EXIT.ok;
  }
  if (r.state === 'pending') {
    const why = r.reason ?? 'not accepted by the network yet';
    ctx.out.result(doc, queuedHint ? `pending: ${why}\nqueued as ${id}; check with: machine distribute result ${id}\n` : `pending: ${why}\n`);
    return EXIT.ok;
  }
  if (ctx.args.json) ctx.io.stdout(`${JSON.stringify(doc, null, 2)}\n`);
  return ctx.out.fail(r.reason ?? 'the command failed', r.fix ?? `machine distribute result ${id}`, EXIT.failure);
}

async function noteAdd(ctx: CommandContext, port: DistributePort, words: string[]): Promise<number> {
  if (words.length === 0) return usageFail(ctx, arityProblem('distribute', 'note add <text>', 'the text of the note', undefined));
  const text = words.join(' ');
  const invalid = validateNoteText(text);
  if (invalid !== undefined) return usageFail(ctx, problem(`${invalid}. Nothing was submitted.`, 'machine distribute note add "<1 to 500 printable characters>"'));
  return submitAndWait(ctx, port, 'note', { op: 'add', text });
}

/** Submits one command, waits up to `waitSeconds` for the result and prints it: the path of every `distribute` verb that submits. */
async function submitAndWait(ctx: CommandContext, port: DistributePort, topic: string, args: unknown): Promise<number> {
  let settings;
  try {
    settings = readDistributeSettings(ctx.configDir);
  } catch (e) {
    if (e instanceof DistributeSettingsError) return ctx.out.fail(e.message, `edit or delete the settings file named above`, EXIT.failure);
    throw e;
  }
  if (!port.daemonRunning(ctx.configDir)) {
    return ctx.out.fail('the daemon is not running: it accepts the commands and applies them in order, so nothing was submitted.', DAEMON_FIX, EXIT.failure);
  }
  let id: string;
  try {
    id = (await port.submit(ctx.configDir, { topic, args })).id;
  } catch (e) {
    return ctx.out.fail(`the daemon did not accept the command: ${(e as Error).message}`, `${DAEMON_FIX} (check it runs), then retry`, EXIT.failure);
  }
  const deadline = port.nowMs() + settings.waitSeconds * 1000;
  for (;;) {
    let r: LogResult;
    try {
      r = await port.result(ctx.configDir, id);
    } catch (e) {
      return ctx.out.fail(`the command was submitted as ${id} but its result cannot be read: ${(e as Error).message}`, `machine distribute result ${id}`, EXIT.failure);
    }
    if (r.state !== 'pending' || port.nowMs() >= deadline) return printResult(ctx, id, r, true);
    await port.sleep(settings.pollMillis);
  }
}

function noteList(ctx: CommandContext): number {
  let state;
  try {
    state = readNotes(ctx.configDir);
  } catch (e) {
    if (e instanceof NotesStateError) return ctx.out.fail(e.message, 'restore or delete the file named above', EXIT.failure);
    throw e;
  }
  const text = state.notes.length === 0 ? 'no note yet (add one with: machine distribute note add <text>)\n' : `${state.notes.map((n) => `${n.n}  ${n.text}  ${n.origin}  ${iso(n.at)}`).join('\n')}\n`;
  ctx.out.result(state, text);
  return EXIT.ok;
}

const TALLY_FIX = 'machine distribute tally incr --by 5';

async function tally(ctx: CommandContext, port: DistributePort, sub: string | undefined, words: string[]): Promise<number> {
  if (sub === 'show') {
    if (words.length > 0) return usageFail(ctx, arityProblem('distribute tally show', '', undefined, words[0]));
    let state;
    try {
      state = readTally(ctx.configDir);
    } catch (e) {
      if (e instanceof TallyStateError) return ctx.out.fail(e.message, 'restore or delete the file named above', EXIT.failure);
      throw e;
    }
    ctx.out.result(state, `tally ${state.total} (applied up to entry ${state.appliedUpTo})\n`);
    return EXIT.ok;
  }
  if (sub === 'reset') {
    if (words.length > 0) return usageFail(ctx, arityProblem('distribute tally reset', '', undefined, words[0]));
    return submitAndWait(ctx, port, TALLY_TOPIC, { op: 'reset' });
  }
  if (sub === 'incr') {
    if (words.length > 0) return usageFail(ctx, arityProblem('distribute tally incr', '[--by <n>]', undefined, words[0]));
    const raw = ctx.args.by;
    const by = raw === undefined ? 1 : /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    const args = { op: 'incr', by };
    const invalid = validateTallyArgs(args);
    if (invalid !== undefined) return usageFail(ctx, problem(`${invalid} (got "${raw ?? ''}"). Nothing was submitted.`, TALLY_FIX));
    return submitAndWait(ctx, port, TALLY_TOPIC, args);
  }
  return usageFail(ctx, problem(`unknown tally operation "${sub ?? ''}".`, TALLY_FIX, `usage: machine distribute ${FORM}`));
}

// The generic verb for a real tool: the arguments are a JSON object in a file (never on the command line), at most 16 KiB (the limit of an app message).
const SUBMIT_MAX_BYTES = 16 * 1024;
const SUBMIT_FIX = 'machine distribute submit --topic <topic> --args-file <file.json>';

async function submit(ctx: CommandContext, port: DistributePort, words: string[]): Promise<number> {
  if (words.length > 0) return usageFail(ctx, arityProblem('distribute submit', '--topic <topic> --args-file <file.json>', undefined, words[0]));
  const { topic, argsFile } = ctx.args;
  if (topic === CMD_TOPIC) return usageFail(ctx, problem('the topic "cmd" is internal: it carries the replicated alias commands and is applied by the daemon itself. Nothing was submitted.', 'machine distribute -- <command>'));
  if (topic === undefined) return usageFail(ctx, problem('`machine distribute submit` needs --topic <topic>.', SUBMIT_FIX));
  if (!TOPIC_PATTERN.test(topic)) return usageFail(ctx, problem(`the topic "${topic}" must match ${String(TOPIC_PATTERN)}. Nothing was submitted.`, SUBMIT_FIX));
  if (argsFile === undefined) return usageFail(ctx, problem('`machine distribute submit` needs --args-file <file.json> (a JSON object).', SUBMIT_FIX));
  let bytes: Buffer;
  try {
    bytes = readFileSync(argsFile);
  } catch (e) {
    return usageFail(ctx, problem(`the arguments file ${argsFile} cannot be read (${(e as Error).message}). Nothing was submitted.`, SUBMIT_FIX));
  }
  if (bytes.length > SUBMIT_MAX_BYTES) return usageFail(ctx, problem(`${argsFile} is ${bytes.length} bytes, above the 16 KiB limit. Nothing was submitted.`, 'put an id or a hash in the arguments and keep the data outside the log'));
  let args: unknown;
  try {
    args = JSON.parse(bytes.toString('utf8'));
  } catch {
    return usageFail(ctx, problem(`${argsFile} is not valid JSON. Nothing was submitted.`, SUBMIT_FIX));
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return usageFail(ctx, problem(`${argsFile} must hold one JSON object. Nothing was submitted.`, SUBMIT_FIX));
  return submitAndWait(ctx, port, topic, args);
}

// The replicated command (D-LOG-12): an alias command (`<@queue> push build.done`) or a plain one; the text is what the admin signed as an allow entry (typed values, never a path); the body is the standard input.
const RUN_FIX = 'machine distribute -- <command>';
const COMMAND_MAX = 2048;

async function runCommandText(ctx: CommandContext, port: DistributePort): Promise<number> {
  // the words after `--` (they may look like options of machine)
  const text = ctx.args.passthrough.join(' ');
  if (text.length > COMMAND_MAX || !/^[\x20-\x7e]+$/.test(text)) return usageFail(ctx, problem(`the command must be 1 to ${COMMAND_MAX} printable ASCII characters: every machine would refuse it. Nothing was submitted.`, RUN_FIX, 'put the data in the body (--stdin), or a reference (an id) in the text'));
  const args: { text: string; stdin?: string } = { text };
  if (ctx.args.sendStdin === true) {
    const read = await readStdinPayload('-', ctx.io);
    if (!read.ok) return usageFail(ctx, problem(read.message, read.kind === 'usage' ? read.fix : RUN_FIX, read.kind === 'usage' ? read.detail : undefined));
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
    if (e instanceof LogSettingsError) return ctx.out.fail(e.message, 'fix or delete the settings file named above', EXIT.failure);
    throw e;
  }
  const size = Buffer.byteLength(JSON.stringify(args));
  if (size > max) {
    return usageFail(ctx, problem(`the command is ${size} bytes, the limit is ${max} (log.maxCommandBytes of log-settings.json, bounded by the 16 KiB message). Nothing was submitted.`, 'send a reference (an id) and keep the data outside the log, or raise maxCommandBytes (16 KiB at most) in log-settings.json on every machine'));
  }
  return submitAndWait(ctx, port, CMD_TOPIC, args);
}

export async function runDistribute(ctx: CommandContext, port: DistributePort): Promise<number> {
  const [verb, sub, ...words] = ctx.rest;
  // a command goes after `--`; a verb takes no `--`
  if ((ctx.args.passthrough ?? []).length > 0) {
    if (verb !== undefined) return usageFail(ctx, problem(`"--" introduces a command to replicate; \`machine distribute ${verb}\` takes none.`, 'machine distribute -- <command>', `usage: machine distribute ${FORM}`));
    return runCommandText(ctx, port);
  }
  if (verb === undefined) return usageFail(ctx, problem('`machine distribute` needs a verb.', 'machine distribute note add <text>', `usage: machine distribute ${FORM}`));
  if (verb === 'note') {
    if (sub === 'add') return noteAdd(ctx, port, words);
    if (sub === 'list') {
      if (words.length > 0) return usageFail(ctx, arityProblem('distribute note list', '', undefined, words[0]));
      return noteList(ctx);
    }
    return usageFail(ctx, problem(`unknown note operation "${sub ?? ''}".`, 'machine distribute note add <text>', `usage: machine distribute ${FORM}`));
  }
  if (verb === 'tally') return tally(ctx, port, sub, words);
  if (verb === 'applier') return runApplier(ctx, sub, words);
  if (verb === 'submit') return submit(ctx, port, sub === undefined ? [] : [sub, ...words]);
  if (verb === 'result') {
    if (sub === undefined) return usageFail(ctx, problem('`machine distribute result` needs the id of a command.', 'machine distribute result <id>', 'the id is printed by `machine distribute note add` when the command is still pending'));
    if (words.length > 0) return usageFail(ctx, arityProblem('distribute result', '<id>', undefined, words[0]));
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
