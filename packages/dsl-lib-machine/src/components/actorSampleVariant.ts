import { createElement, useEffect, useState, type ReactElement } from 'react';
import { useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';
import { hasActor, withActorSamples, type ActorVariant } from '../lib/actorSample.js';
import type { TableRow } from '../lib/requestsTableRows.js';

// A/B test `actor-command` (MACH-329): where the actor and the payload of a command read among the allow requests. Display only, on the sample data of a scenario.
// Same pattern as allowedDetailVariant.ts. No variant is deleted before the user picks.

const OPTIONS = {
  badges: { label: '1 Badges', hint: 'Actor and stdin rule as badges under the command; payload in the open row.' },
  from: { label: '2 Sender', hint: 'Actor under From -> To, payload excerpt under the command; whole payload in the open row.' },
  columns: { label: '3 Columns', hint: 'Actor and payload size in their own column; payload in the open row.' },
  viewer: { label: '4 Viewer', hint: 'One button under the command names the actor and opens the payload in a dialog.' },
  grouped: { label: '5 Grouped', hint: 'One row per actor, like a set: tick its commands and read their payloads in the open row.' },
} as const;

const SPEC = { id: 'actor-command', label: 'Command with actor (sample)', initial: 'badges', options: OPTIONS } as const;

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
