import { blockedList, checkPolicySize, denyText, entryExpansion, type CommandAlias, isTypedDeny, templateExamples, parseTemplate, entryFromText, unallowableCommand, type DenyEntry, type DenyOverlap, type PolicyBody, type PolicyEntry, type Shell } from '@wadeck-app/machine-core';
import { platformOfShell, entryLine, expansionLines } from './allowText.js';
import { policyFiles } from './policyMode.js';

// What the person reads about the deny list (deny-list.md, section 5): how a block is built from what was typed, how it is shown, the review before the passphrase.
// One place for `machine admin block`, `machine policy block`, `machine allowed` and the two `--list`.

/** A block as shown: the shell, the text as signed (JSON-escaped, nothing hides in it), `[typed]` for a template, the words of the admin. */
export function blockLine(entry: DenyEntry): string {
  return `${entry.shell}  ${JSON.stringify(denyText(entry))}${isTypedDeny(entry) ? '  [typed]' : ''}${entry.reason === undefined ? '' : `  (reason: ${entry.reason})`}`;
}

/** The lines of the section "Blocked" of a list, numbered as `--remove --index` takes them; empty when the policy has no block (nothing is shown then). */
export function blockedSection(body: Pick<PolicyBody, 'deny' | 'aliases'>, indent: string): string[] {
  const blocked = body.deny ?? [];
  if (blocked.length === 0) return [];
  return [`${indent}Blocked (wins over every allow, for every peer):`, ...blocked.flatMap((entry, i) => [`${indent}  #${i + 1} ${blockLine(entry)}`, ...expansionLines(entry, body.aliases, `${indent}      `)])];
}

/**
 * The entry of a block: an exact entry, or a typed one when the text holds a placeholder (same reader as an allow, `entryFromText`), with the optional reason. A block has no lifetime
 * and no input (DL-4, DL-5). Every refusal names the cause and that nothing was signed.
 */
export function buildBlockEntry(text: string, shell: Shell, reason?: string, aliases: readonly CommandAlias[] = []): DenyEntry {
  let built: PolicyEntry;
  try {
    built = entryFromText(text, shell, undefined, aliases);
  } catch (e) {
    const detail = (e as { detail?: unknown }).detail;
    throw new Error(`${typeof detail === 'string' ? detail : (e as Error).message}. Nothing was signed`);
  }
  // An exact text no Allow can write can never be matched by a request either (decision 123): a block of it would be a block of nothing. A typed text was parsed above.
  if (!('template' in built)) {
    const never = unallowableCommand(shell, text, aliases);
    if (never !== undefined) throw new Error(`${never.message}. Nothing was signed`);
  }
  const base = 'template' in built ? { shell, template: built.template } : { shell, command: (built as { command: string }).command };
  return { ...base, ...(reason === undefined ? {} : { reason }) } as DenyEntry;
}

/**
 * What the new block does to the allow lists (DL-8), before the passphrase. A typed block judges by a whitelist of its own types: a value outside them is NOT blocked, and the
 * examples below are a sample, never a proof. The block is per shell: the same text allowed under another shell stays allowed.
 */
export function overlapLines(overlap: DenyOverlap, entry: DenyEntry, nameOf: (list: string) => string, now: number): string[] {
  const lines: string[] = [];
  if (overlap.blockedAllows.length > 0) {
    lines.push(`[warn] this block refuses ${overlap.blockedAllows.length} entr${overlap.blockedAllows.length === 1 ? 'y' : 'ies'} that ${overlap.blockedAllows.length === 1 ? 'is' : 'are'} allowed now${isTypedDeny(entry) ? ' (found by the accepted examples of the template: a sample, not a proof)' : ''}; they stay in the list and can never run while the block stands:`);
    for (const hit of overlap.blockedAllows) lines.push(`  ${hit.list === 'defaults' ? 'default list' : `own list of ${nameOf(hit.list)}`} #${hit.index} ${entryLine(hit.entry, now)}`);
  } else {
    lines.push('[info] no entry of the allow lists is refused by this block (nothing allowed here matches it).');
  }
  for (const other of overlap.otherShells) {
    lines.push(`[warn] ${JSON.stringify(denyText(entry))} is also allowed under the shell ${other}: it is NOT blocked there (a block is per shell). Not covered: add --shell ${other} to block it there too`);
  }
  return lines;
}

/** The accepted and refused examples of a typed block, for the review: what the block stops, and what it does not stop. */
export function typedBlockSummary(entry: DenyEntry, aliases: readonly CommandAlias[] = []): string[] {
  if (!isTypedDeny(entry)) return [];
  const expanded = entryExpansion(entry, aliases);
  const examples = templateExamples(parseTemplate(expanded?.text ?? entry.template, entry.shell), platformOfShell(entry.shell));
  return [
    `Typed block (shell ${entry.shell}): ${JSON.stringify(entry.template)}`,
    ...(expanded === undefined || expanded.uses.length === 0 ? [] : [`  expands to: ${expanded.text}`]),
    ...examples.accepted.map((l) => `  blocked: ${l}`),
    ...examples.refused.map((l) => `  NOT blocked (outside the types): ${l}`),
    '  A typed block is a whitelist of values: a value outside the types is not matched and stays allowed if an allow entry covers it. These examples come from the validator that runs on the target; they are a sanity check, not a safeguard.',
  ];
}

/** The size line of a policy as an admin document, and its warning (DL-13). Throws the refusal text above the cap: nothing is signed. */
export function sizeLines(body: PolicyBody, machineName: string): string[] {
  const size = checkPolicySize(body, machineName);
  if (size.over) throw new Error(`${size.error as string}. Nothing was signed`);
  return [size.line, ...(size.warning === undefined ? [] : [size.warning])];
}

/** The note of an install that stores a policy under the deny file name (Q1); empty when the policy has no block. */
export function storedWithBlocksNote(configDir: string, body: PolicyBody, mode: 'admin' | 'local' = 'admin'): string {
  const n = blockedList(body).length;
  if (n === 0) return '';
  const files = policyFiles(configDir, mode);
  return `[info] this policy holds ${n} block${n === 1 ? '' : 's'}: it is stored in ${files.denyPolicy} and ${files.policy} is removed. A build older than the deny list (after \`machine cli rollback\`) then finds no policy and refuses every command, instead of running without the blocks\n`;
}

/** DL-16: what a change of policy mode says about the blocks of the line that stops applying; undefined when it has none. */
export function blocksStopLine(body: Pick<PolicyBody, 'deny'> | undefined): string | undefined {
  const n = (body?.deny ?? []).length;
  return n === 0 ? undefined : `${n} blocked entr${n === 1 ? 'y stops' : 'ies stop'} being enforced`;
}
