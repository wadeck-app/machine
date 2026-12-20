// The words of `machine admin cmd-alias` and `machine policy cmd-alias` (command-aliases.md section 7): `set [<machine>] <name> <text>`, `rm [<machine>] <name>`,
// `list [<machine>]`. The machine is given on the admin form only. The text is ONE argument, taken verbatim: several words are refused with the fix, so that the
// alias is signed exactly as typed (a shell that splits a text must never decide what is signed).

export const CMD_ALIAS_ADMIN_USAGE =
  'usage: machine admin cmd-alias set <machine> <name> "<text>" | machine admin cmd-alias rm <machine> <name> | machine admin cmd-alias list <machine>   (a command alias is written <@name> in an entry or a request; the text is ONE quoted argument; `machine admin alias` names machines, not commands)';
export const CMD_ALIAS_POLICY_USAGE =
  'usage: machine policy cmd-alias set <name> "<text>" | machine policy cmd-alias rm <name> | machine policy cmd-alias list   (a command alias is written <@name> in an entry or a request; the text is ONE quoted argument)';

export type CmdAliasWords = { ok: true; mode: 'set' | 'remove' | 'list'; reference?: string; name?: string; text?: string } | { ok: false; message: string };

/**
 * `words`: the positional words after `cmd-alias` (the operation first). `passthrough`: the words after `--`, the way to give a text that starts with a dash.
 * `program`: `machine admin` (a machine reference comes first) or `machine policy` (this machine).
 */
export function cmdAliasWords(words: string[], passthrough: string[], usage: string, program: 'machine admin' | 'machine policy'): CmdAliasWords {
  const [op, ...args] = words;
  const admin = program === 'machine admin';
  const mode = op === 'set' ? 'set' : op === 'rm' || op === 'remove' ? 'remove' : op === 'list' ? 'list' : undefined;
  if (mode === undefined) return { ok: false, message: `${op === undefined ? 'missing operation' : `unknown operation "${op}"`}: ${usage}` };
  const reference = admin ? args.shift() : undefined;
  if (admin && reference === undefined) return { ok: false, message: `missing <machine>: ${usage}` };
  if (mode === 'list') {
    if (args.length > 0 || passthrough.length > 0) return { ok: false, message: `list takes no name or text: ${usage}` };
    return { ok: true, mode, ...(reference === undefined ? {} : { reference }) };
  }
  const name = args.shift();
  if (name === undefined) return { ok: false, message: `missing <name>: ${usage}` };
  if (mode === 'remove') {
    if (args.length > 0 || passthrough.length > 0) return { ok: false, message: `rm takes only the name: ${usage}` };
    return { ok: true, mode, name, ...(reference === undefined ? {} : { reference }) };
  }
  // The text: the one word after the name, or the one word after `--`.
  const texts = [...args, ...passthrough];
  if (texts.length === 0) return { ok: false, message: `missing the text of <@${name}>: ${usage}` };
  if (texts.length > 1) {
    return { ok: false, message: `the text of <@${name}> must be ONE quoted argument (got ${texts.length} words: ${texts.map((t) => JSON.stringify(t)).join(' ')}): write ${program} cmd-alias set ${admin ? '<machine> ' : ''}${name} "${texts.join(' ')}" so that it is signed exactly as typed` };
  }
  return { ok: true, mode, name, text: texts[0] as string, ...(reference === undefined ? {} : { reference }) };
}
