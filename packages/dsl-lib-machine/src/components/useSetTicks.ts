import { useState } from 'react';
import { aliasTicks, aliasesOfSelection, defaultTicks, selectionOf, type AliasTicks, type AllowSet } from '../lib/allowSetFlow.js';
import type { CommandAlias } from '@wadeck-app/machine-core';
import type { AllowSetEntry } from '../lib/allowSetFlow.js';
import { allTicks, tickState, type TickState } from '../lib/setTickState.js';
import type { AllowSetItem } from './requestRows.js';

/** What the owner ticked in ONE set, and what an Allow of it signs. */
export interface SetSelection {
  ticked: ReadonlySet<number>;
  /** The aliases the owner ticked itself (alone, or before the entry that uses it). */
  aliasPicks: ReadonlySet<string>;
  /** The names signed with this selection (ticked, or used by a ticked entry) and the ticked entries that lock each. */
  aliasSel: AliasTicks;
  picked: AllowSetEntry[];
  signedAliases: CommandAlias[];
  /** The entries that could be signed and are not ticked: marked declined once the policy is delivered. Definitions signed ALONE decline nothing (the entries come after the alias). */
  toDecline: number[];
}

/** Every alias the set proposes (that can be signed) is ticked until the owner unticks it: one that no entry uses is signed on its own (MACH-232). */
const defaultAliasPicks = (set: Pick<AllowSet, 'proposedAliases'>): ReadonlySet<string> => new Set((set.proposedAliases ?? []).filter((a) => a.pickable).map((a) => a.name));

/**
 * The ticks of every set of the Requests table, in ONE place (D-set-actions-in-bar): the open row reads and changes them, the row actions and the batch bar sign them. A set nobody
 * touched has the ticks the page proposes. Kept while its row is folded.
 */
export function useSetTicks() {
  const [ticks, setTicks] = useState<Readonly<Record<string, ReadonlySet<number>>>>({});
  const [aliases, setAliases] = useState<Readonly<Record<string, ReadonlySet<string>>>>({});

  const selectionOfSet = (item: Pick<AllowSetItem, 'set'>): SetSelection => {
    const { set } = item;
    const ticked = ticks[set.id] ?? defaultTicks(set);
    const aliasPicks = aliases[set.id] ?? defaultAliasPicks(set);
    const { picked, toDecline } = selectionOf(set.entries, ticked);
    const signedAliases = aliasesOfSelection(set, picked, aliasPicks);
    return { ticked, aliasPicks, aliasSel: aliasTicks(set, ticked, aliasPicks), picked, signedAliases, toDecline: picked.length === 0 && signedAliases.length > 0 ? [] : toDecline };
  };

  const tick = (set: Pick<AllowSet, 'id' | 'entries'>, index: number, on: boolean) =>
    setTicks((prev) => {
      const next = new Set(prev[set.id] ?? defaultTicks(set));
      if (on) {
        next.add(index);
      } else {
        next.delete(index);
      }
      return { ...prev, [set.id]: next };
    });

  const tickAlias = (set: Pick<AllowSet, 'id' | 'proposedAliases'>, name: string, on: boolean) =>
    setAliases((prev) => {
      const next = new Set(prev[set.id] ?? defaultAliasPicks(set));
      if (on) {
        next.add(name);
      } else {
        next.delete(name);
      }
      return { ...prev, [set.id]: next };
    });

  /** The whole set ticked: every entry and every alias that can be signed (the tick of the set itself). */
  const tickAll = (set: Pick<AllowSet, 'id' | 'entries' | 'proposedAliases'>) => {
    const all = allTicks(set);
    setTicks((prev) => ({ ...prev, [set.id]: all.entries }));
    setAliases((prev) => ({ ...prev, [set.id]: all.aliases }));
  };

  /** The whole set unticked: no entry, no alias. */
  const untickAll = (set: Pick<AllowSet, 'id'>) => {
    setTicks((prev) => ({ ...prev, [set.id]: new Set<number>() }));
    setAliases((prev) => ({ ...prev, [set.id]: new Set<string>() }));
  };

  /** All, none or partial (how many of how many): what the set says of its children. */
  const stateOf = (item: Pick<AllowSetItem, 'set'>): TickState => {
    const s = selectionOfSet(item);
    return tickState(item.set, s.ticked, s.aliasSel.signed);
  };

  /** Something to sign: at least one entry or one definition (the Allow of a set with nothing ticked is not offered). */
  const hasSelection = (item: Pick<AllowSetItem, 'set'>): boolean => {
    const s = selectionOfSet(item);
    return s.picked.length > 0 || s.signedAliases.length > 0;
  };

  return { selectionOf: selectionOfSet, tick, tickAlias, tickAll, untickAll, stateOf, hasSelection, /** Changes with every tick: a memo that reads the ticks depends on it. */ version: [ticks, aliases] as const };
}

export type SetTicks = ReturnType<typeof useSetTicks>;
