// The words of `machine admin cmd-alias` and `machine policy cmd-alias` (command-aliases.md section 7): `set [<machine>] <name> <text>`, `rm [<machine>] <name>`,
// `list [<machine>]`. The machine is given on the admin form only. The text is ONE argument, taken verbatim: several words are refused with the fix, so that the
// alias is signed exactly as typed (a shell that splits a text must never decide what is signed).

import type { UsageProblem } from './cliTypes.js';
import { problem } from './usageFail.js';

export const CMD_ALIAS_ADMIN_USAGE =
  'usage: machine admin cmd-alias set <machine> <name> "<text>" | machine admin cmd-alias rm <machine> <name> | machine admin cmd-alias list <machine>   (a command alias is written <@name> in an entry or a request; the text is ONE quoted argument; `machine admin alias` names machines, not commands)';
export const CMD_ALIAS_POLICY_USAGE =
  'usage: machine policy cmd-alias set <name> "<text>" | machine policy cmd-alias rm <name> | machine policy cmd-alias list   (a command alias is written <@name> in an entry or a request; the text is ONE quoted argument)';

export type CmdAliasWords = { ok: true; mode: 'set' | 'remove' | 'list'; reference?: string; name?: string; text?: string } | { ok: false; problem: UsageProblem };

/**
 * `words`: the positional words after `cmd-alias` (the operation first). `passthrough`: the words after `--`, the way to give a text that starts with a dash.
 * `program`: `machine admin` (a machine reference comes first) or `machine policy` (this machine). A refusal is a usage problem: cause, the exact command, the usage line in the log.
 */
export function cmdAliasWords(words: string[], passthrough: string[], program: 'machine admin' | 'machine policy'): CmdAliasWords {
  const [op, ...args] = words;
  const admin = program === 'machine admin';
  const detail = admin ? CMD_ALIAS_ADMIN_USAGE : CMD_ALIAS_POLICY_USAGE;
  const base = `${program} cmd-alias`;
  const bad = (cause: string, fix: string): CmdAliasWords => ({ ok: false, problem: problem(cause, fix, detail) });
  const mode = op === 'set' ? 'set' : op === 'rm' || op === 'remove' ? 'remove' : op === 'list' ? 'list' : undefined;
  if (mode === undefined) {
    return bad(op === undefined ? `\`${base}\` needs an operation: set, rm or list.` : `unknown cmd-alias operation "${op}".`, `${base} list${admin ? ' <machine>' : ''}`);
  }
  const reference = admin ? args.shift() : undefined;
  const on = reference === undefined ? (admin ? ' <machine>' : '') : ` ${reference}`;
  const opName = op === 'remove' ? 'rm' : op;
  if (admin && reference === undefined) {
    return bad(`\`${base} ${opName}\` needs a machine.`, `${base} ${opName} <machine>${mode === 'list' ? '' : mode === 'remove' ? ' <name>' : ' <name> "<text>"'}`);
  }
  if (mode === 'list') {
    if (args.length > 0 || passthrough.length > 0) {
      return bad(`\`${base} list\` takes no name or text.`, `${base} list${on}`);
    }
    return { ok: true, mode, ...(reference === undefined ? {} : { reference }) };
  }
  const name = args.shift();
  if (name === undefined) {
    return bad(`\`${base} ${opName}\` needs a name.`, `${base} ${opName}${on} <name>${mode === 'set' ? ' "<text>"' : ''}`);
  }
  if (mode === 'remove') {
    if (args.length > 0 || passthrough.length > 0) {
      return bad(`\`${base} rm\` takes only the name.`, `${base} rm${on} ${name}`);
    }
    return { ok: true, mode, name, ...(reference === undefined ? {} : { reference }) };
  }
  // The text: the one word after the name, or the one word after `--`.
  const texts = [...args, ...passthrough];
  if (texts.length === 0) {
    return bad(`\`${base} set\` needs the text of <@${name}>.`, `${base} set${on} ${name} "<text>"`);
  }
  if (texts.length > 1) {
    return bad(`the text of <@${name}> must be ONE quoted argument (got ${texts.length} words).`, `${base} set${on} ${name} "${texts.join(' ')}"`);
  }
  return { ok: true, mode, name, text: texts[0] as string, ...(reference === undefined ? {} : { reference }) };
}
