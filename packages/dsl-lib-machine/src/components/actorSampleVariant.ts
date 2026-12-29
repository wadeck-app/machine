import { createElement, useEffect, useState, type ReactElement } from 'react';
import { useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';
import { hasActor, withActorSamples, type ActorVariant } from '../lib/actorSample.js';
import type { TableRow } from '../lib/requestsTableRows.js';

// A/B test `actor-command` (MACH-329): how the allowed stdin of a command with an actor reads among the allow requests. Display only, on the sample data of a scenario.
// Same pattern as allowedDetailVariant.ts. No variant is deleted before the user picks.

const OPTIONS = {
  chips: { label: '1 Chips', hint: 'One chip per allowed field under the command; values against the rules in the open row.' },
  line: { label: '2 Line', hint: 'The allowed fields on one compact line under the command; table in the open row.' },
  column: { label: '3 Column', hint: 'The allowed fields in their own column; table in the open row.' },
  dialog: { label: '4 Dialog', hint: 'A button under the command opens the field, rule, value table in a dialog.' },
  grouped: { label: '5 Grouped', hint: 'The commands of an actor share one row: tick them there, one table per command in the open row.' },
} as const;

const SPEC = { id: 'actor-command', label: 'Command with actor (sample)', initial: 'chips', options: OPTIONS } as const;

export interface ActorSample {
  /** The commands unticked in the open rows. */
  off: ReadonlySet<string>;
  tick: (command: string, on: boolean) => void;
  /** The rows whose Allow look-alike is open. */
  asking: TableRow[] | null;
  ask: (rows: TableRow[] | null) => void;
}

// useAbTest reads the browser storage and throws when it is unavailable: it is mounted only under the dock, so the table of the installed app never depends on it.
function Switcher({ onValue }: { onValue: (variant: ActorVariant) => void }) {
  const test = useAbTest<ActorVariant>(SPEC);
  useRegisterAbTests([test]);
  useEffect(() => onValue(test.value), [test.value, onValue]);
  return null;
}

/**
 * `rows`: the rows to show, those carrying an actor drawn in the chosen variant (the first one where the host has no dock). The switcher is offered only when
 * `all` (every row of the table, whatever the filters) holds such a row; the caller renders it.
 */
export function useActorSample(all: readonly TableRow[], shown: TableRow[]): { rows: TableRow[]; sample: ActorSample; switcher: ReactElement | null } {
  const host = useAbExperiments();
  const [variant, setVariant] = useState<ActorVariant>(SPEC.initial);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [asking, ask] = useState<TableRow[] | null>(null);
  const switcher = host?.enabled === true && all.some(hasActor) ? createElement(Switcher, { onValue: setVariant }) : null;
  const tick = (command: string, on: boolean) => setOff((prev) => new Set(on ? [...prev].filter((c) => c !== command) : [...prev, command]));
  return { rows: withActorSamples(shown, variant, off), switcher, sample: { off, tick, asking, ask } };
}
