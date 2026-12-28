import { createElement, useEffect, useState, type ReactElement } from 'react';
import { useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';
import { actorSampleRows, type ActorRowShape } from '../lib/actorDeclarationSample.js';
import { filterEntries, type StateFilter } from '../lib/requestsTable.js';
import type { TableRow } from '../lib/requestsTableRows.js';

// A/B test `actor-declaration-rows` (MACH-329): how an actor declaration reads among the allow requests. Display only, on sample data: the actor feature does not exist.
// Same pattern as allowedDetailVariant.ts. No variant is deleted before the user picks.

export type ActorDeclarationVariant = 'row' | 'batch' | 'message' | 'one' | 'dialog';

const OPTIONS = {
  row: { label: '1 Actor row', hint: 'One row per actor, like a single request: fields in the open row, Allow opens the card under the table.' },
  batch: { label: '2 Batch row', hint: 'One batch row per actor, like a set: tick messages in the open row, Allow opens the dialog.' },
  message: { label: '3 Message rows', hint: 'One row per message type; tick several and use the batch bar.' },
  one: { label: '4 One row', hint: 'The whole declaration is one batch row: everything is in its open row.' },
  dialog: { label: '5 Dialog', hint: 'One row per actor, the open row says nothing more about fields: they are in the Allow dialog.' },
} as const;

const SHAPES: Record<ActorDeclarationVariant, ActorRowShape> = { row: 'actor', batch: 'batch', message: 'message', one: 'all', dialog: 'actor' };

const SPEC = { id: 'actor-declaration-rows', label: 'Actor declaration (sample)', initial: 'row', options: OPTIONS } as const;

export interface ActorSample {
  variant: ActorDeclarationVariant;
  /** The sample rows the filters of the table keep. */
  rows: TableRow[];
  /** The messages unticked in the open rows ("task.list"). */
  off: ReadonlySet<string>;
  tick: (key: string, on: boolean) => void;
  /** The rows whose Allow look-alike is open. */
  asking: TableRow[] | null;
  ask: (rows: TableRow[] | null) => void;
}

// useAbTest reads the browser storage and throws when it is unavailable: it is mounted only under the dock, so the table of the installed app never depends on it.
function Switcher({ onValue }: { onValue: (variant: ActorDeclarationVariant) => void }) {
  const test = useAbTest<ActorDeclarationVariant>(SPEC);
  useRegisterAbTests([test]);
  useEffect(() => onValue(test.value), [test.value, onValue]);
  return null;
}

/** `sample` is null where the host has no dock (the app as installed): the table then has no sample row at all. `switcher` must be rendered by the caller. */
export function useActorSample(to: string | undefined, filter: { state: StateFilter; query: string }): { sample: ActorSample | null; switcher: ReactElement | null } {
  const host = useAbExperiments();
  const [variant, setVariant] = useState<ActorDeclarationVariant | null>(null);
  const [askedAtMs] = useState(() => Date.now() - 60_000);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [asking, ask] = useState<TableRow[] | null>(null);
  if (host?.enabled !== true) {
    return { sample: null, switcher: null };
  }
  const switcher = createElement(Switcher, { onValue: setVariant });
  if (variant === null) {
    return { sample: null, switcher };
  }
  const tick = (key: string, on: boolean) => setOff((prev) => new Set(on ? [...prev].filter((k) => k !== key) : [...prev, key]));
  return { switcher, sample: { variant, rows: filterEntries(actorSampleRows(SHAPES[variant], to ?? 'this machine', askedAtMs), filter), off, tick, asking, ask } };
}
