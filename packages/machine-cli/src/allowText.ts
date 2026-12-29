import {
  actorNameProblem,
  parseInputDeclaration,
  describeInput,
  describeLimits,
  describeType,
  entryExpansion,
  entryFromText,
  entryText,
  isTyped,
  parseLifetime,
  parseTemplate,
  TemplateError,
  templateExamples,
  type CommandAlias,
  type InputDeclaration,
  type LifetimeInput,
  platformOfShell,
  type PolicyEntry,
  type Shell,
} from '@wadeck-app/machine-core';
import { whenText } from './humanTime.js';

// How an allow-list entry is built from what the owner typed and shown back to the owner: one place for `machine admin allow`,
// `machine policy allow`, `machine allowed` and `machine policy allow --list`.

/** The platform a shell implies, for the examples shown before signing (the target checks with its own platform when it runs). */
export { platformOfShell };

/** The entry text as shown: JSON-escaped (nothing hides in it), the tag `typed`, the lifetime when limited, the calls left when the counter is known. */
export function entryDescription(entry: PolicyEntry, now: number, used?: number): string {
  const limited = entry.limits !== undefined && (entry.limits.maxCalls !== undefined || entry.limits.expiresAt !== undefined);
  // The input an entry accepts is part of what it authorizes (decision 114): shown next to the command, wherever the entry is listed.
  const input = entry.input !== undefined ? `  [${describeInput(entry.input)}]` : '';
  const actor = entry.actor !== undefined ? `  [message to actor "${entry.actor}", not run in a shell]` : '';
  return `${JSON.stringify(entryText(entry))}${isTyped(entry) ? '  [typed]' : ''}${actor}${input}${limited ? `  (${describeLimits(entry.limits, now, used)})` : ''}`;
}

export const entryLine = (entry: PolicyEntry, now: number, used?: number): string => `${entry.shell}  ${entryDescription(entry, now, used)}`;

/** The FULL line an entry (or a block) stands for after expansion of its command aliases, or undefined when it uses none (command-aliases.md section 5). */
export function expandedText(entry: { template?: string; command?: string }, aliases: readonly CommandAlias[] | undefined): string | undefined {
  const expansion = entryExpansion(entry, aliases ?? []);
  return expansion === undefined || expansion.uses.length === 0 ? undefined : expansion.text;
}

/** `expands to: <full line>` under an entry that uses a command alias; no line for any other entry. Never cut: what runs is what the person signs. */
export function expansionLines(entry: { template?: string; command?: string }, aliases: readonly CommandAlias[] | undefined, indent: string): string[] {
  const text = expandedText(entry, aliases);
  return text === undefined ? [] : [`${indent}expands to: ${text}`];
}

/**
 * The entry of a signing request: an exact entry, or a typed one when the text holds a placeholder, with the lifetime of --times, --for or
 * --until. Every refusal names the cause, the fix, and that nothing was signed.
 */
export function buildAllowEntry(text: string, shell: Shell, flags: LifetimeInput, now: number, input?: InputDeclaration, aliases: readonly CommandAlias[] = [], actor?: string): PolicyEntry {
  const badActor = actor === undefined ? undefined : actorNameProblem(actor);
  if (badActor !== undefined) {
    throw new Error(`${badActor}. Nothing was signed`);
  }
  try {
    const built = entryFromText(text, shell, parseLifetime(flags, now), aliases);
    const entry = actor === undefined ? built : { ...built, actor };
    return input === undefined ? entry : { ...entry, input: { ...input, chars: [...input.chars] } };
  } catch (e) {
    if (e instanceof TemplateError) {
      throw new Error(`${e.detail}. Nothing was signed`);
    }
    if (e instanceof Error) {
      // The lifetime flags (parseLifetime) throw plain errors that already name the flag: they are wrapped with the same closing sentence.
      // violations-suppress: ts/no-err-message-direct the message of a plain Error is the text to wrap, there is no typed field for it
      throw new Error(`${e.message}. Nothing was signed`);
    }
    throw e;
  }
}

/** What the owner reads before the passphrase for a typed entry (R10): the template, each placeholder, the lifetime, the examples. Empty for an exact entry. */
export function typedSummary(entry: PolicyEntry, now: number, aliases: readonly CommandAlias[] = []): string[] {
  if (!isTyped(entry)) {
    return [];
  }
  // The template is read AFTER expansion of its command aliases: the placeholders, the bounds and the examples are those of the line that would run.
  const expanded = expandedText(entry, aliases);
  const template = parseTemplate(expanded ?? entry.template, entry.shell);
  const platform = platformOfShell(entry.shell);
  const examples = templateExamples(template, platform);
  const lifetime = describeLimits(entry.limits, now);
  return [
    `Typed entry (shell ${entry.shell}): ${JSON.stringify(entry.template)}`,
    ...(expanded === undefined ? [] : [`  expands to: ${expanded}`]),
    ...template.tokens.flatMap((t) => (t.kind === 'placeholder' ? [`  ${t.label}: ${describeType(t.spec)}`] : [])),
    `  lifetime: ${lifetime}`,
    ...examples.accepted.map((l) => `  accepted: ${l}`),
    ...examples.refused.map((l) => `  refused: ${l}`),
    '  These examples come from the same validator as the one that runs on the target. They are a sanity check, not a safeguard: read the template and its bounds.',
  ];
}

/** "limits updated" for an entry that existed with other limits; "renews" for the Allow of a renewal (`--renew`, the generation went up: the counter starts again). */
export function renewalLines(renewed: Array<{ before: PolicyEntry; after: PolicyEntry }>, now: number): string[] {
  return renewed.map(({ before, after }) =>
    after.limits?.renewals !== undefined
      ? `  ~ renews ${JSON.stringify(entryText(after))}: ${describeLimits(before.limits, now)} -> ${describeLimits(after.limits, now)} (the counter starts again)`
      : `  ~ limits updated: ${JSON.stringify(entryText(after))} (${describeLimits(before.limits, now)} -> ${describeLimits(after.limits, now)})`,
  );
}

/** The default entries with limits that a new per-peer list did not copy: the peer loses them. */
export function leftOutLines(leftOut: PolicyEntry[], peerName: string, now: number): string[] {
  if (leftOut.length === 0) {
    return [];
  }
  return [
    `[warn] "${peerName}" had no list of its own and ${leftOut.length} default entr${leftOut.length === 1 ? 'y' : 'ies'} with limits ${leftOut.length === 1 ? 'was' : 'were'} NOT copied (a call counter belongs to the default list): "${peerName}" loses ${leftOut.length === 1 ? 'it' : 'them'}. Allow ${leftOut.length === 1 ? 'it' : 'each'} for this peer again if it must keep ${leftOut.length === 1 ? 'it' : 'them'}:`,
    ...leftOut.map((e) => `    ${entryLine(e, now)}`),
  ];
}

/**
 * What the owner reads before the passphrase for an entry that accepts an input (decision 114): what the payload may be, and what it can never be. `added`: the
 * families the format needed that were not typed (said, never silent).
 */
export function inputSummary(input: InputDeclaration, added: readonly string[]): string[] {
  const lines = [
    `Input on stdin: ${describeInput(input)}`,
    '  The payload is DATA: it is written to the stdin of the command and nowhere else (never its command line, its environment, a shell or a log); the audit log keeps its size and SHA-256 only.',
    `  Every character must be in the union above (a whitelist); NUL, the other control characters except the line feed, and bidirectional controls are always refused.${input.format === 'json' ? ` It must parse as strict JSON (nesting at most 32, no duplicate key, no __proto__, constructor or prototype key); ${input.fields === undefined ? "the fields themselves are the command's to validate." : 'machine refuses any field outside the list above and any value outside its type; a text field can still hold any sentence, so the command treats it as data.'}` : ''}`,
    '  The daemon judges the RAW bytes: JSON unicode escapes inside strings (backslash-u sequences, for NUL or a bidi control) are NOT interpreted here, the command that receives the payload decodes them and must validate its fields; zero-width and private-use characters are not refused by utf8-text.',
  ];
  if (added.length > 0) {
    lines.push(`  [info] --stdin json implies the "${added.join('+')}" family (the structure characters of JSON): added to the union.`);
  }
  if (input.chars.includes('utf8-text')) {
    lines.push('  [warn] utf8-text allows ANY text (quotes, shell characters, accents, line feeds): it is safe only because the payload goes to stdin and nowhere else; the command must treat it as data and never build a command line from it.');
  }
  lines.push('  This policy is version 3: a target that is not up to date refuses it by name (machine cli update there).');
  return lines;
}

/** The input an entry declares from `--stdin text|json --stdin-max <n>k --stdin-chars <families>` (decision 114), or undefined. Throws InputDeclarationError with the fix. */
export function inputOf(args: { stdin?: string; stdinMax?: string; stdinChars?: string }): { declaration: InputDeclaration; added: string[] } | undefined {
  if (args.stdin === undefined) {
    return undefined;
  }
  return parseInputDeclaration({ format: args.stdin, ...(args.stdinMax !== undefined ? { max: args.stdinMax } : {}), ...(args.stdinChars !== undefined ? { chars: args.stdinChars } : {}) });
}

/** Up to this many dropped entries are named; more are only counted (a long clean-up must not flood the terminal). */
const PRUNED_NAMED = 3;

/**
 * What an edit dropped from the lists before the size check of the sealed document: ONE line with the count (an expired entry can no longer run anything,
 * so nothing is asked), and the entries with when each expired only when there are `PRUNED_NAMED` or fewer. Nothing dropped: no line.
 */
export function prunedLines(dropped: readonly PolicyEntry[], now: number): string[] {
  const n = dropped.length;
  if (n === 0) {
    return [];
  }
  return [
    `  also removed ${n} expired entr${n === 1 ? 'y' : 'ies'}`,
    ...(n <= PRUNED_NAMED ? dropped.map((e) => `    ${e.shell}  ${JSON.stringify(entryText(e))}${e.limits?.expiresAt === undefined ? '' : `  (expired ${whenText(e.limits.expiresAt, now)})`}`) : []),
  ];
}
