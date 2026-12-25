import { TOPIC_PATTERN } from '@wadeck-app/machine-core';
import { EXIT, type CommandContext } from './cliTypes.js';
import { addApplier, checkAppliers, removeApplier, undeliveredCause, undeliveredFix, undeliveredTopics } from './log/applierRegistry.js';
import { readExternalAppliers } from './log/externalAppliers.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

// `machine distribute applier add|list|remove|check`: the owner's way to edit <configDir>/log-appliers.json (tool-applier-contract.md section 5), local only: nothing
// goes through the daemon or the network. Restart the daemon after add or remove (the file is read at start).

export const APPLIER_FORM = 'applier add --topic <t> --exec <absolute path> [--arg <a>]... [--timeout-seconds n] | applier list | applier remove --topic <t> | applier check [--topic <t>]';
const ADD_FIX = 'machine distribute applier add --topic <topic> --exec <absolute path> [--arg <a>]... [--timeout-seconds <n>]';
const RESTART = 'restart the daemon to apply it (the file is read at start)';

/** An error that carries its own `Fix:` becomes `[fail] cause` + `Fix: ...`; any other error keeps the file it names as the place to look. */
function failFrom(ctx: CommandContext, e: unknown): number {
  const message = (e as Error).message;
  const at = message.indexOf(' Fix: ');
  return at === -1 ? ctx.out.fail(message, 'machine distribute applier list', EXIT.failure) : ctx.out.fail(message.slice(0, at), message.slice(at + ' Fix: '.length), EXIT.failure);
}

function add(ctx: CommandContext, words: string[]): number {
  if (words.length > 0) return usageFail(ctx, arityProblem('distribute applier add', '--topic <t> --exec <absolute path>', undefined, words[0]));
  const { topic, exec, timeoutSeconds } = ctx.args;
  if (topic === undefined) return usageFail(ctx, problem('`machine distribute applier add` needs --topic <topic>.', ADD_FIX));
  if (!TOPIC_PATTERN.test(topic)) return usageFail(ctx, problem(`the topic "${topic}" must match ${String(TOPIC_PATTERN)}. Nothing was written.`, ADD_FIX));
  if (exec === undefined) return usageFail(ctx, problem('`machine distribute applier add` needs --exec <absolute path of the executable>.', ADD_FIX));
  if (exec.startsWith('<@')) {
    return usageFail(ctx, problem(`--exec ${exec}: a command alias is not accepted here (it is a signed text of the allowed list, not a local executable): give the absolute path of the executable. Nothing was written.`, ADD_FIX, 'tool-applier-contract.md section 5: --exec takes the absolute path of an executable, no PATH lookup, no alias'));
  }
  if (timeoutSeconds !== undefined && !/^\d+$/.test(timeoutSeconds)) return usageFail(ctx, problem(`--timeout-seconds must be a whole number of seconds (got "${timeoutSeconds}"). Nothing was written.`, `${ADD_FIX.replace(' [--timeout-seconds <n>]', '')} --timeout-seconds 60`));
  try {
    const e = addApplier(ctx.configDir, { topic, command: exec, args: ctx.args.applierArgs, ...(timeoutSeconds === undefined ? {} : { timeoutSeconds: Number(timeoutSeconds) }) });
    ctx.out.result({ topic: e.topic, command: e.command, args: e.args, timeoutMs: e.timeoutMs }, `applier of "${e.topic}" registered: ${e.command}\nnext: ${RESTART}; check it with: machine distribute applier check --topic ${e.topic}\n`);
    return EXIT.ok;
  } catch (e) {
    return failFrom(ctx, e);
  }
}

function remove(ctx: CommandContext, words: string[]): number {
  if (words.length > 0) return usageFail(ctx, arityProblem('distribute applier remove', '--topic <t>', undefined, words[0]));
  const { topic } = ctx.args;
  if (topic === undefined) return usageFail(ctx, problem('`machine distribute applier remove` needs --topic <topic>.', 'machine distribute applier remove --topic <topic>', 'machine distribute applier list shows the registered topics'));
  try {
    removeApplier(ctx.configDir, topic);
  } catch (e) {
    return failFrom(ctx, e);
  }
  ctx.out.result({ topic, removed: true }, `applier of "${topic}" removed; ${RESTART}. Commands of this topic decided from now on are recorded as failed here.\n`);
  return EXIT.ok;
}

async function list(ctx: CommandContext, words: string[]): Promise<number> {
  if (words.length > 0) return usageFail(ctx, arityProblem('distribute applier list', '', undefined, words[0]));
  try {
    const entries = readExternalAppliers(ctx.configDir);
    const undelivered = await undeliveredTopics(ctx.configDir);
    const text = entries.length === 0 ? 'no external applier registered (add one: machine distribute applier add --topic <t> --exec <absolute path>)\n' : `${entries.map((e) => `${e.topic}  ${e.command}${e.args.length === 0 ? '' : `  args ${JSON.stringify(e.args)}`}  timeout ${e.timeoutMs / 1000}s`).join('\n')}\n`;
    ctx.out.result({ appliers: entries.map((e) => ({ topic: e.topic, command: e.command, args: e.args, timeoutMs: e.timeoutMs })), undelivered }, text);
    for (const u of undelivered) ctx.out.warn(undeliveredCause(u.topic, u.count), undeliveredFix(u.topic));
    return EXIT.ok;
  } catch (e) {
    return failFrom(ctx, e);
  }
}

function check(ctx: CommandContext, words: string[]): number {
  if (words.length > 0) return usageFail(ctx, arityProblem('distribute applier check', '[--topic <t>]', undefined, words[0]));
  let results;
  try {
    results = checkAppliers(ctx.configDir, ctx.args.topic);
  } catch (e) {
    return failFrom(ctx, e);
  }
  const text = results.length === 0 ? 'no external applier registered: nothing to check\n' : `${results.map((r) => (r.ok ? `${r.topic}  ok  ${r.command}` : `${r.topic}  FAILED`)).join('\n')}\n`;
  ctx.out.result({ checks: results }, text);
  let code: number = EXIT.ok;
  for (const r of results) if (!r.ok) code = ctx.out.fail(`${r.topic}: ${r.cause}`, r.fix, EXIT.failure);
  return code;
}

export async function runApplier(ctx: CommandContext, sub: string | undefined, words: string[]): Promise<number> {
  if (sub === 'add') return add(ctx, words);
  if (sub === 'remove' || sub === 'rm') return remove(ctx, words);
  if (sub === 'list') return list(ctx, words);
  if (sub === 'check') return check(ctx, words);
  return usageFail(ctx, problem(sub === undefined ? '`machine distribute applier` needs an operation: add, list, remove or check.' : `unknown applier operation "${sub}".`, 'machine distribute applier list', `usage: machine distribute ${APPLIER_FORM}`));
}
