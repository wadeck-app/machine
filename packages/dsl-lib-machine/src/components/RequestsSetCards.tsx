import React from 'react';
import { VerticalStack } from '@wadeck-app/dsl-ui';
import type { TableRow } from '../lib/requestsTableRows.js';
import { AllowSetCard } from './AllowSetCard.js';
import { SlotPortal } from './forks/DomSlot.js';
import type { RequestsTableController } from './useRequestsTable.js';

/** The card of every set, mounted here once and shown in the expansion of its row (DomSlot): a folded row keeps its ticks and its progress. */
export function RequestsSetCards({ c, saferMode }: { c: RequestsTableController; saferMode: boolean }) {
  return (
    <>
      {c.rows.flatMap((r: TableRow) => {
        if (r.src.kind !== 'set') return [];
        const item = r.src.item;
        return [
          <SlotPortal el={c.slotOf(item.set.id)} id={item.set.id} key={item.set.id}>
            <VerticalStack as="ul" gap="gap-2">
              <AllowSetCard
                set={item.set}
                machineRef={item.machineRef}
                canAllow={item.canAllow}
                allowNote={item.allowNote}
                fetchedAtMs={item.fetchedAtMs}
                saferMode={saferMode}
                variant="panel"
                api={c.api}
                onActive={(set) => {
                  c.s.setSetsActive((prev) => {
                    const rest = Object.fromEntries(Object.entries(prev).filter(([id]) => id !== item.set.id));
                    return set === null ? rest : { ...rest, [item.set.id]: item };
                  });
                }}
                onAnswered={(id, text) => {
                  c.s.setSetsAnswered((prev) => new Set(prev).add(id));
                  if (text !== undefined) c.s.setResult({ tone: 'success', text });
                  c.a.refresh();
                }}
              />
            </VerticalStack>
          </SlotPortal>,
        ];
      })}
    </>
  );
}
