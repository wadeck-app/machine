import { createElement, useEffect, useState, type ReactElement } from 'react';
import { useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';
import { actorSampleRows, type ActorVariant } from '../lib/actorSample.js';
import { filterEntries, type StateFilter } from '../lib/requestsTable.js';
import type { TableRow } from '../lib/requestsTableRows.js';

// A/B test `actor-command` (MACH-329): where the actor and the payload of a command read among the allow requests. Display only, on sample data.
// Same pattern as allowedDetailVariant.ts. No variant is deleted before the user picks.

const OPTIONS = {
  badges: { label: '1 Badges', hint: 'Actor and stdin rule as badges under the command; payload in the open row.' },
  from: { label: '2 Sender', hint: 'Actor under From -> To, payload excerpt under the command; whole payload in the open row.' },
  columns: { label: '3 Columns', hint: 'Actor and Payload have their own columns; payload in the open row.' },
  viewer: { label: '4 Viewer', hint: 'One button under the command names the actor and opens the payload in a dialog.' },
  grouped: { label: '5 Grouped', hint: 'One row per actor, like a set: tick its commands and read their payloads in the open row.' },
} as const;

const SPEC = { id: 'actor-command', label: 'Command with actor (sample)', initial: 'badges', options: OPTIONS } as const;

export interface ActorSample {
  /** The sample rows the filters of the table keep. */
  rows: TableRow[];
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

/** `sample` is null where the host has no dock (the app as installed): the table then has no sample row at all. `switcher` must be rendered by the caller. */
export function useActorSample(to: string | undefined, filter: { state: StateFilter; query: string }): { sample: ActorSample | null; switcher: ReactElement | null } {
  const host = useAbExperiments();
  const [variant, setVariant] = useState<ActorVariant | null>(null);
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
  const tick = (command: string, on: boolean) => setOff((prev) => new Set(on ? [...prev].filter((c) => c !== command) : [...prev, command]));
  return { switcher, sample: { rows: filterEntries(actorSampleRows(variant, to ?? 'this machine', askedAtMs, off), filter), off, tick, asking, ask } };
}
