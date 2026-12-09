import React, { useMemo, useRef, useState } from 'react';
import { Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import type { AllowSet } from '../lib/allowSetFlow.js';
import { AllowSetCard } from './AllowSetCard.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { BlockTitle } from './forks/BlockTitle.js';

// The sets of commands that callers asked for in ONE request (allow-set-request.md, slice 3): one card per open set, on this machine and, from the admin machine, on the others. The
// section is absent when nothing waits. A set that left the list of the page while its card shows a progress stays until the owner dismisses it, like a held request.

/** A set with where it comes from: what the card needs to sign for it and to resolve it. */
export interface AllowSetItem {
  set: AllowSet;
  /** `self`, or the uuid of the machine that holds it. */
  machineRef: string;
  /** Whether Allow is offered for that machine. */
  canAllow: boolean;
  /** Why not, and what to run instead (empty when it is). */
  allowNote: string;
  /** Epoch milliseconds at which `secondsLeft` was read. */
  fetchedAtMs: number;
}

export interface AllowSetsProps {
  items: readonly AllowSetItem[];
  /** Why the sets of a machine may be missing (one sentence each); shown as warnings. */
  errors?: readonly string[];
  saferMode?: boolean;
  /** Re-runs the page's sources after an Allow or a Deny. */
  onRefresh?: (source?: string) => Promise<void>;
}

const NO_ERRORS: readonly string[] = [];

export function AllowSets({ items, errors = NO_ERRORS, saferMode = false, onRefresh }: AllowSetsProps) {
  const api = useRef<AllowApi | null>(null);
  api.current ??= shellAllowApi();
  // The sets that were decided here (denied, or signed and dismissed), by id: hidden even when the next pull still lists them for a few seconds.
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<Readonly<Record<string, AllowSetItem>>>({});
  const [line, setLine] = useState<string | null>(null);

  const shown = useMemo(() => {
    const live = items.filter((i) => !answered.has(i.set.id));
    const orphans = Object.values(active).filter((a) => !answered.has(a.set.id) && !live.some((i) => i.set.id === a.set.id));
    return [...live, ...orphans];
  }, [items, answered, active]);

  if (shown.length === 0 && errors.length === 0 && line === null) return null;

  return (
    <VerticalStack gap="gap-2">
      {shown.length > 0 && <BlockTitle title="Sets of commands: a caller asked for several at once" />}
      {line !== null && <Notice variant="success" label={line} />}
      {errors.map((e) => (
        <Notice key={e} variant="warning" label={e} />
      ))}
      {shown.length > 0 && api.current !== null && (
        <LabelledStack as="ul" gap="2">
          {shown.map((item) => (
            <AllowSetCard
              key={item.set.id}
              set={item.set}
              machineRef={item.machineRef}
              canAllow={item.canAllow}
              allowNote={item.allowNote}
              fetchedAtMs={item.fetchedAtMs}
              saferMode={saferMode}
              api={api.current as AllowApi}
              onActive={(set) =>
                setActive((prev) => {
                  const rest = Object.fromEntries(Object.entries(prev).filter(([id]) => id !== item.set.id));
                  return set === null ? rest : { ...rest, [item.set.id]: item };
                })
              }
              onAnswered={(id, text) => {
                setAnswered((prev) => new Set(prev).add(id));
                if (text !== undefined) setLine(text);
                void onRefresh?.('requests');
              }}
            />
          ))}
        </LabelledStack>
      )}
    </VerticalStack>
  );
}
