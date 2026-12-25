import { EXIT, type CommandContext } from './cliTypes.js';
import { DistributeSettingsError, readDistributeSettings } from './distributeSettings.js';
import type { DistributePort, LogResult } from './distributeTypes.js';
import { NotesStateError, readNotes, validateNoteText } from './notesApplier.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

// `machine distribute ...`: the commands of the ordered log (wrapper-contract.md): a command is submitted to the daemon, accepted by the network, then applied in
// the same order on every machine. First verbs, on the demo state of notesApplier.ts:
//   distribute note add <text>   submit, wait up to `waitSeconds` (distribute-settings.json) for the result. Exit 0 done or still pending (queued), 1 failed, 2 usage
//   distribute note list         the notes of THIS machine (local file, no daemon)
//   distribute result <id>       the state of one command. Exit 0 done or pending, 1 failed
// `--json`: one document {id, state, reason?, fix?, index?} (list: {appliedUpTo, notes}).

const FORM = 'note add <text> | note list | result <id>';
const DAEMON_FIX = 'machine daemon';

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

const entryText = (r: LogResult): string => (r.index === undefined ? '' : ` (entry ${r.index})`);

/** Prints one result and returns its exit code. `queuedHint`: the line that says how to check a command that is still pending. */
function printResult(ctx: CommandContext, id: string, r: LogResult, queuedHint: boolean): number {
  const doc = { id, state: r.state, ...(r.reason !== undefined ? { reason: r.reason } : {}), ...(r.fix !== undefined ? { fix: r.fix } : {}), ...(r.index !== undefined ? { index: r.index } : {}) };
  if (r.state === 'done') {
    ctx.out.result(doc, `done${entryText(r)}\n`);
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
    id = (await port.submit(ctx.configDir, { topic: 'note', args: { op: 'add', text } })).id;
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

export async function runDistribute(ctx: CommandContext, port: DistributePort): Promise<number> {
  const [verb, sub, ...words] = ctx.rest;
  if (verb === undefined) return usageFail(ctx, problem('`machine distribute` needs a verb.', 'machine distribute note add <text>', `usage: machine distribute ${FORM}`));
  if (verb === 'note') {
    if (sub === 'add') return noteAdd(ctx, port, words);
    if (sub === 'list') {
      if (words.length > 0) return usageFail(ctx, arityProblem('distribute note list', '', undefined, words[0]));
      return noteList(ctx);
    }
    return usageFail(ctx, problem(`unknown note operation "${sub ?? ''}".`, 'machine distribute note add <text>', `usage: machine distribute ${FORM}`));
  }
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
  return usageFail(ctx, problem(`unknown distribute verb "${verb}".`, 'machine distribute note add <text>', `usage: machine distribute ${FORM}`));
}
