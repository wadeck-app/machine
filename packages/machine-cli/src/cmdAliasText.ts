import { isTyped, type CommandAliasEdit, type CommandAliasUse, type CommandAliasView, type PolicyEntry } from '@wadeck-app/machine-core';
import { pathPrefixRefusal, unsafeTypedWarnings } from './allowSafety.js';

// What the person reads about command aliases (command-aliases.md section 5). Pure text: the approval of a definition (BEFORE the passphrase), the refusal to remove
// an alias that is used, the definitions of `machine allowed`. Every text is printed whole: an alias that is cut in a summary is the silent-widening case.

type ChangedEdit = Extract<CommandAliasEdit, { changed: true }>;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Where an entry is, in words: `default list #2`, `own list of laptop #1`, `deny list #3`. */
export function useWhere(use: Pick<CommandAliasUse, 'list' | 'index'>, nameOf: (uuid: string) => string): string {
  if (use.list === 'defaults') {
    return `default list #${use.index}`;
  }
  if (use.list === 'deny') {
    return `deny list #${use.index}`;
  }
  return `own list of ${nameOf(use.list)} #${use.index}`;
}

export const useHead = (use: CommandAliasUse, nameOf: (uuid: string) => string): string => `${useWhere(use, nameOf)}  ${use.shell}  ${JSON.stringify(use.text)}  (${use.list === 'deny' ? 'block, ' : ''}${use.typed ? 'typed' : 'exact'})`;

/** The approval of one definition (new, changed, removed): old and new text in full, EVERY use with its full expansion before and after, and whether it widens. */
export function aliasApprovalLines(edit: ChangedEdit, machine: string, nameOf: (uuid: string) => string): string[] {
  const tag = `<@${edit.name}>`;
  if (edit.after === undefined) {
    return [`Command alias ${tag} on "${machine}": removed`, `  removes ${tag} (it was: ${edit.before ?? ''})`, '  nothing uses it', '  widens: no (a removal only restricts)'];
  }
  if (edit.before === undefined) {
    return [
      `Command alias ${tag} on "${machine}": new`,
      `  text: ${edit.after}`,
      ...(edit.uses.length === 0
        ? ['  no entry uses it: no command is allowed by this change (an entry that names it is signed separately: machine admin allow)']
        : [`  used by ${plural(edit.uses.length, 'entry', 'entries')}`]),
      '  widens: no (a new alias allows nothing by itself)',
    ];
  }
  return [
    `Command alias ${tag} on "${machine}": CHANGED`,
    `  old: ${edit.before}`,
    `  new: ${edit.after}`,
    ...(edit.uses.length === 0
      ? ['  no entry uses it']
      : [
          `  used by ${plural(edit.uses.length, 'entry', 'entries')}: every one of them now runs the new text${edit.uses.some((u) => u.list === 'deny') ? ' (a block now blocks the new text, not the old one)' : ''}`,
          ...edit.uses.flatMap((u) => [`    ${useHead(u, nameOf)}`, `      was: ${u.before}`, `      now: ${u.after ?? ''}`]),
        ]),
    `  widens: ${edit.widens ? 'yes (entries that use it run other text after this change, and it needs your signature like every change that widens rights)' : 'no'}`,
  ];
}

/**
 * What `machine admin cmd-alias` shows before the question: one line for a new alias or a removal (nothing can widen: a new alias allows nothing by itself, a removal only restricts),
 * the WHOLE review for a changed text (every entry that uses it runs other text after it: the silent-widening case).
 */
export function aliasChangeLines(edit: ChangedEdit, machine: string, nameOf: (uuid: string) => string): string[] {
  if (edit.after === undefined) {
    return [`- <@${edit.name}> (was: ${edit.before ?? ''})`];
  }
  if (edit.before === undefined) {
    return [`+ <@${edit.name}> = ${edit.after}`];
  }
  return aliasApprovalLines(edit, machine, nameOf);
}

/** The `machine ... --remove` line that removes one use, for the refusal to remove a used alias. */
function removeLine(use: CommandAliasUse, machine: string, program: string, nameOf: (uuid: string) => string): string {
  const base = use.list === 'deny' ? `${program} block ${machine}` : use.list === 'defaults' ? `${program} allow ${machine}` : `${program} allow ${machine} --peer ${nameOf(use.list)}`;
  return `${base} --remove --index ${use.index}`;
}

/** The refusal to remove an alias that entries use: every entry, the exact commands that remove them, no cascade. `program`: `machine admin` or `machine policy`. */
export function aliasInUseMessage(name: string, uses: readonly CommandAliasUse[], machine: string, program: 'machine admin' | 'machine policy', nameOf: (uuid: string) => string): string {
  const lines = uses.map((u) => {
    // `machine policy allow` has no machine argument: the local form names the machine only in the admin form.
    const line = removeLine(u, machine, program, nameOf);
    return `  ${useWhere(u, nameOf)}: ${u.shell} ${JSON.stringify(u.text)}  ->  ${program === 'machine policy' ? line.replace(` ${machine}`, '') : line}`;
  });
  return [
    `<@${name}> is used by ${plural(uses.length, 'entry', 'entries')} on "${machine}": it cannot be removed while an entry names it (no cascade), so that no entry is left pointing at nothing. Remove the entries first:`,
    ...lines,
    'then remove the alias. Nothing was signed',
  ].join('\n');
}

/** The definitions of a policy for `machine allowed`: the full text and how many entries use each. */
export function aliasListLines(view: readonly CommandAliasView[], indent: string): string[] {
  if (view.length === 0) {
    return [`${indent}(no command alias)`];
  }
  return view.flatMap((a) => [
    `${indent}<@${a.name}> = ${a.text}  (${a.uses === 0 ? 'not used' : `used by ${plural(a.uses, 'entry', 'entries')}`})`,
    ...(a.warning === undefined ? [] : [`${indent}  [warn] <@${a.name}>: ${a.warning}`]),
  ]);
}

/**
 * The safety checks of an Allow (path-token refusal of decision 180, the cases a type cannot make safe) on every TYPED entry that uses the alias, read AFTER the
 * change: a new text must not slip a program past a check that the entry passed with the old one (T-143). `refusals` stop the signing, `warnings` are printed.
 */
export function aliasChecks(edit: ChangedEdit): { refusals: string[]; warnings: string[] } {
  const refusals: string[] = [];
  const warnings: string[] = [];
  for (const use of edit.uses) {
    if (!use.typed || use.list === 'deny' || use.after === undefined) {
      continue;
    }
    const entry = { shell: use.shell, template: use.text } as PolicyEntry;
    if (!isTyped(entry)) {
      continue;
    }
    const refusal = pathPrefixRefusal(use.after);
    if (refusal !== undefined) {
      refusals.push(`refused: ${useWhere(use, (u) => u)} ${JSON.stringify(use.text)} would read ${JSON.stringify(use.after)} after this change, and ${refusal.replace(/^[^,]*, and /, '')} (change <@${edit.name}> or remove that entry). Nothing was signed`);
    }
    for (const warning of unsafeTypedWarnings(entry, edit.body.aliases ?? [])) warnings.push(`${useWhere(use, (u) => u)} ${JSON.stringify(use.text)}: ${warning}`);
  }
  return { refusals, warnings };
}
