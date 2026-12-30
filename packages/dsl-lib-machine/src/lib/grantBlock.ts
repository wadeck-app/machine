import type { InputDeclaration } from '@wadeck-app/machine-core';
import { choiceFromAsk, type CallerAsk } from './callerAsk.js';
import type { BatchRow } from './batchAllow.js';
import type { LifetimeChoice } from './lifetimeChoice.js';
import { readOnlyVerdict } from './quickAllow.js';

// What an Allow signs, named the same way for a single request and for the entries of a set (MACH-211, T4): machine, shell, exact text, what a typed template also matches, the stdin rule,
// then the lifetime. Pure text: no React, no I/O.

/** One entry the signature puts in a policy, as the owner reads it. */
export interface GrantEntry {
  shell: string;
  /** The exact command, or the typed template that is signed. */
  text: string;
  /** A typed template: it also matches other commands of the same form. */
  widened: boolean;
  /** The line an alias stands for. */
  expanded?: string;
  /** The rule on the payload the entry accepts on stdin. */
  stdin?: InputDeclaration;
  /** The entry is a MESSAGE to an actor, not a command: its name and where its program is set, in words (MACH-331). */
  actorLine?: string;
}

export const WIDENING_LINE = 'Also matches other commands of the same form: the parts in <angle brackets> accept any value of that kind.';

/** The distinct entries of a selection (same shell, text, stdin rule and actor once), first seen first. */
export function grantEntries(rows: ReadonlyArray<Pick<BatchRow, 'shell' | 'command' | 'typed' | 'input' | 'actor' | 'actorLine'> & { expanded?: string }>): GrantEntry[] {
  const out: GrantEntry[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const key = JSON.stringify([r.shell, r.command, r.input ?? null, r.actor ?? null]);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push({ shell: r.shell, text: r.command, widened: r.typed === true, ...(r.expanded !== undefined ? { expanded: r.expanded } : {}), ...(r.input !== undefined ? { stdin: r.input } : {}), ...(r.actorLine !== undefined ? { actorLine: r.actorLine } : {}) });
  }
  return out;
}

/** The title of the dialog that signs part of ONE set: "Allow 2 of 5 entries of "name" on machine?". */
export function setAllowTitle(i: { picked: number; total: number; setName: string; machines: string }): string {
  return `Allow ${i.picked} of ${i.total} ${i.total === 1 ? 'entry' : 'entries'} of "${i.setName}" on ${i.machines}?`;
}

const askLifetime = (a: CallerAsk): string | undefined => (a.times !== undefined ? `${a.times} ${a.times === 1 ? 'call' : 'calls'}` : a.for);

/**
 * What the callers asked for as a lifetime, applied or reported (Q4: the lifetime is the dialog's own, pre-filled from the hint). `chosen`: the owner already picked the lifetime (the bar, the header
 * dropdown): the ask is only reported. Several different asks, or one the dialog cannot pre-fill, apply nothing and say so. An ask with a reason only says nothing.
 */
export function hintedLifetime(asks: ReadonlyArray<CallerAsk | undefined>, chosen: boolean): { choice?: LifetimeChoice; line?: string } {
  const withLifetime = asks.filter((a): a is CallerAsk => a !== undefined && askLifetime(a) !== undefined);
  if (withLifetime.length === 0) {
    return {};
  }
  const words = [...new Set(withLifetime.map((a) => askLifetime(a) as string))];
  if (chosen) {
    return { line: `The caller${words.length === 1 ? '' : 's'} asked for ${words.join(', ')}. The lifetime below is the one you chose.` };
  }
  if (words.length > 1) {
    return { line: `The callers asked different lifetimes (${words.join(', ')}): none is applied. Pick one below.` };
  }
  const choice = choiceFromAsk(withLifetime[0] as CallerAsk);
  if (choice === undefined) {
    return { line: `The caller asked for ${words[0]}, which cannot be pre-filled: pick a lifetime below.` };
  }
  return { choice, line: `The caller asked for ${words[0]}: it is pre-filled below. You can change it.` };
}

// MACH-255: a confirmation proportional to what changes. Above FOLD_ABOVE entries, the recognised read-only exact commands (nothing to read twice) fold behind one control; every
// entry with a parameter that accepts any value, a stdin rule, or a command that is not recognised as read-only stays listed.
const FOLD_ABOVE = 5;

const isRoutine = (e: GrantEntry): boolean => !e.widened && e.stdin === undefined && e.expanded === undefined && e.actorLine === undefined && readOnlyVerdict({ shell: e.shell, command: e.text }).readOnly;

export interface GrantSections {
  /** Shown at once, in the order of the selection. */
  listed: GrantEntry[];
  /** Behind one "Show" control; empty for a small set or when folding would hide fewer than two entries. */
  folded: GrantEntry[];
  /** The shell every entry runs in; absent when they differ (each entry then names its own). */
  shell?: string;
}

export function grantSections(entries: readonly GrantEntry[]): GrantSections {
  const shells = [...new Set(entries.map((e) => e.shell))];
  const shell = shells.length === 1 ? { shell: shells[0] as string } : {};
  const routine = entries.length > FOLD_ABOVE ? entries.filter(isRoutine) : [];
  if (routine.length < 2) {
    return { listed: [...entries], folded: [], ...shell };
  }
  return { listed: entries.filter((e) => !routine.includes(e)), folded: routine, ...shell };
}

/** The one line the confirmation opens with: how many commands, where, in which shell, and how many of each kind. */
export function grantSummary(machine: string, entries: readonly GrantEntry[]): string {
  const shells = [...new Set(entries.map((e) => e.shell))].sort();
  // A message to an actor is not a command: its text says nothing about what the actor does, so it is never counted as read-only.
  const messages = entries.filter((e) => e.actorLine !== undefined).length;
  const commands = entries.filter((e) => e.actorLine === undefined);
  const readOnly = commands.filter((e) => !e.widened && readOnlyVerdict({ shell: e.shell, command: e.text }).readOnly).length;
  const wildcard = commands.filter((e) => e.widened).length;
  const other = commands.length - readOnly - wildcard;
  const parts = [
    ...(messages > 0 ? [`${messages} ${messages === 1 ? 'message to an actor' : 'messages to actors'}`] : []),
    ...(readOnly > 0 ? [`${readOnly} recognised read-only`] : []),
    ...(wildcard > 0 ? [`${wildcard} with parameters that accept any value`] : []),
    ...(other > 0 ? [`${other} exact ${other === 1 ? 'command' : 'commands'} not recognised as read-only`] : []),
  ];
  const shellText = shells.length === 1 ? `shell ${shells[0]}` : `shells ${shells.slice(0, -1).join(', ')} and ${shells[shells.length - 1]}`;
  return `${entries.length} ${entries.length === 1 ? 'command' : 'commands'} on ${machine}, ${shellText}: ${parts.join(', ')}.`;
}
