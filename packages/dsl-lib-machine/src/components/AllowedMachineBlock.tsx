import { BATCH_LIFETIME_MORE_OPTIONS, BATCH_LIFETIME_OPTIONS, choiceOfBatchOption, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { DataTable, HorizontalStack, Notice, type SortDir, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { useMemo, useRef, useState } from 'react';
import type { AllowApi } from '../lib/allowFlow.js';
import type { EditAction, EditOutcome } from '../lib/allowedEdit.js';
import { AllowedEntryDetails } from './AllowedEntryDetails.js';
import { DecideDetails } from './DecideDetails.js';
import { DetailPanel } from './DetailPanel.js';
import { FactLines } from './FactLines.js';
import { actionsColumn, columnsOf, lifetimeColumn, OPENS_NOTHING } from './allowedColumns.js';
import { useAllowedDetailVariant } from './allowedDetailVariant.js';
import type { AllowedEntryData, AllowedMachineData } from './AllowedList.js';


/** True when the entry shows under the search word (empty: all): its command, shell, list, peer or lifetime contains it. */
export const matches = (needle: string, e: AllowedEntryData): boolean =>
  needle === '' || [e.text, e.shell, e.listLabel, e.peerName, e.lifetimeText].some((field) => field.toLowerCase().includes(needle));

// Default variant (neutral) on purpose: the danger signals (widening, an empty list) are in the dialog and in the extension window. keepSelection: a Cancel must not lose the selection.
const BATCH_ACTIONS: Array<{ label: string; action: string; keepSelection: boolean; options?: Array<{ id: string; label: string }>; moreOptions?: Array<{ id: string; label: string }> }> = [
  // The new lifetime is picked in the bar (the same options as the Allow of the Requests page): picking it starts the signature, like the select of a row.
  { label: 'Change lifetime', action: 'lifetime', keepSelection: true, options: [...BATCH_LIFETIME_OPTIONS], moreOptions: [...BATCH_LIFETIME_MORE_OPTIONS] },
  { label: 'Delete selected', action: 'delete', keepSelection: true },
];

export interface AllowedMachineBlockProps {
  machine: AllowedMachineData;
  /** The entries that match the search. */
  rows: AllowedEntryData[];
  needle: string;
  sortCol: string;
  sortDir: SortDir;
  onSortColChange: (col: string) => void;
  onSortDirChange: (dir: SortDir) => void;
  refreshing: boolean;
  /** A change is asked: the list owns the dialog and the signature, so that a change of tab loses neither. */
  onEdit: (action: EditAction['kind'], rows: AllowedEntryData[], choice?: LifetimeChoice) => void;
  /** A signature started from the table is being made: no other lifetime can be picked. */
  pending: boolean;
  /** Something the person must read about what was asked here. */
  onNotice: (outcome: EditOutcome) => void;
}

/** The body of the tab of one machine: ONE short status line, its problem or empty state, and ONE table. Read-only; every command is text. */
export function AllowedMachineBlock({ machine, rows, needle, sortCol, sortDir, onSortColChange, onSortDirChange, refreshing, onEdit, pending, onNotice }: AllowedMachineBlockProps) {
  const total = machine.entries.length;
  // The columns are a stable array (DataTable normalises them once per identity): the handler is reached through a ref.
  const editRef = useRef(onEdit);
  editRef.current = onEdit;
  const canEdit = machine.canEdit && machine.version !== null;
  const variant = useAllowedDetailVariant();
  const columns = useMemo(() => {
    const base = columnsOf(variant, canEdit);
    if (!canEdit) {
      return base;
    }
    const lifetime = lifetimeColumn((r, kind) => editRef.current('lifetime', [r], { kind, customKind: 'duration', customText: '' }), pending);
    return [...base.map((c) => (c.key === 'lifetimeText' ? lifetime : c)), actionsColumn((a, r) => editRef.current(a, r))];
  }, [canEdit, variant, pending]);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const panelRow = variant === 'panel' ? rows.find((r) => r.key === picked) : undefined;
  const opens = !OPENS_NOTHING.has(variant);
  return (
    <VerticalStack as="section" gap="gap-2" ariaLabel={`Allowed on ${machine.name}`}>
      <HorizontalStack wrap align="items-baseline" gap="gap-0" gapX="gap-3">
        <Text size="sm" tone="muted" text={machine.sourceText} />
        {machine.version !== null ? <Text size="sm" tone="muted" text={`version ${machine.version}`} /> : null}
        {machine.signedText !== '' ? (
          <Tooltip content={machine.signedIso}>
            <Text size="sm" tone="muted" text={machine.signedText} />
          </Tooltip>
        ) : null}
      </HorizontalStack>
      {machine.problem !== '' ? <Notice variant="danger" label={machine.problem} /> : null}
      {machine.emptyText !== '' ? (
        <LabelledStack direction="block">
          <Text tone="muted" size="sm" text={`${machine.emptyText} Allow a first command with `} />
          <Text mono size="sm" wrap="anywhere" text={machine.fillCommand} />
        </LabelledStack>
      ) : null}
      {machine.version !== null && total === 0 ? <Notice variant="default" label={`Nothing is allowed for ${machine.name}: this policy has no entry, so every command is refused.`} /> : null}
      {total > 0 ? (
        <>
          <Text block size="sm" tone="muted" text="">
            {canEdit ? (
              'Add from a terminal: '
            ) : (
              <>
                {/* One line that says why nothing can be changed here, and where to do it. */}
                <Text size="sm" tone="muted" text={machine.editNote} />
                {' Add from a terminal: '}
              </>
            )}
            <Text mono size="sm" wrap="anywhere" text={machine.fillCommand} />
            {canEdit ? '.' : opens ? '. Open a row for the command that withdraws it.' : '.'}
          </Text>
          <HorizontalStack gap="gap-3" align="items-start" itemSizes={panelRow === undefined ? ['flex'] : ['flex', 'fixed']}>
          <DataTable<AllowedEntryData>
            id={`allowed-${machine.uuid}`}
            rows={rows}
            columns={columns}
            rowKey="key"
            sortCol={sortCol}
            sortDir={sortDir}
            onSortColChange={onSortColChange}
            onSortDirChange={onSortDirChange}
            refreshing={refreshing}
            // Several rows open at once (MACH-130): the default of the DataTable is an accordion, so the mode is named.
            {...(opens ? { expansion: { $type: 'AllowedEntryDetails' } } : {})}
            expansionMode="multiple"
            renderNode={(_node, ctx) => {
              const row = ctx['row'] as AllowedEntryData;
              if (variant === 'lean') {
                return <FactLines row={row} canEdit={canEdit} />;
              }
              if (variant === 'decide') {
                return <DecideDetails row={row} canEdit={canEdit} onAction={(a, r) => editRef.current(a, [r])} />;
              }
              return <AllowedEntryDetails row={row} machine={machine} />;
            }}
            {...(variant === 'panel' ? { onRowClick: (r: AllowedEntryData) => setPicked((p) => (p === r.key ? undefined : r.key)) } : {})}
            {...(canEdit
              ? {
                  selectable: true,
                  batchActions: BATCH_ACTIONS,
                  onBatchAction: (action: string, chosen: AllowedEntryData[], info?: { skipped: AllowedEntryData[]; optionId?: string }) => {
                    // A selected row that left the list (or is hidden by the search) is not acted on: when none is left, say so instead of doing nothing.
                    if (chosen.length === 0) {
                      onNotice({ tone: 'warning', text: 'The selected entries are no longer shown (the list changed, or the search hides them): nothing was changed. Select them again.' });
                      return;
                    }
                    editRef.current(action === 'delete' ? 'delete' : 'lifetime', chosen, info?.optionId !== undefined ? choiceOfBatchOption(info.optionId) : undefined);
                  },
                }
              : {})}
            expandLabel="Show details"
            collapseLabel="Hide details"
            emptyMessage={`No entry matches "${needle}" on ${machine.name}. Clear the search to see all ${total}.`}
          />
          {panelRow !== undefined ? <DetailPanel row={panelRow} canEdit={canEdit} onAction={(a, r) => editRef.current(a, [r])} onClose={() => setPicked(undefined)} /> : null}
          </HorizontalStack>
        </>
      ) : null}
      {machine.aliases !== undefined && machine.aliases.length > 0 ? (
        <VerticalStack as="section" gap="gap-1" ariaLabel={`Command aliases on ${machine.name}`}>
          <Text size="sm" tone="muted" text="Command aliases (read-only here; define them with machine admin cmd-alias). Changing an alias changes every entry that uses it." />
          {machine.aliases.map((a) => (
            <Text key={a.name} block mono size="sm" wrap="anywhere" text={`<@${a.name}> = ${a.text}  (used by ${a.uses} ${a.uses === 1 ? 'entry' : 'entries'})`} />
          ))}
        </VerticalStack>
      ) : null}
    </VerticalStack>
  );
}
