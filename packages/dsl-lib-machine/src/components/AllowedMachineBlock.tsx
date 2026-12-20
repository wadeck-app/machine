import { BATCH_LIFETIME_MORE_OPTIONS, BATCH_LIFETIME_OPTIONS, choiceOfBatchOption, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { Badge, DataTable, HorizontalStack, Icon, IconButton, Notice, type SortDir, type TableColumn, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { PatternText } from './PatternText.js';
import { useMemo, useRef, useState } from 'react';
import type { AllowApi } from '../lib/allowFlow.js';
import type { EditAction, EditOutcome } from '../lib/allowedEdit.js';
import { AllowedEditDialog } from './AllowedEditDialog.js';
import { AllowedEntryDetails } from './AllowedEntryDetails.js';
import type { AllowedEntryData, AllowedMachineData } from './AllowedList.js';


/** True when the entry shows under the search word (empty: all): its command, shell, list, peer or lifetime contains it. */
export const matches = (needle: string, e: AllowedEntryData): boolean =>
  needle === '' || [e.text, e.shell, e.listLabel, e.peerName, e.lifetimeText].some((field) => field.toLowerCase().includes(needle));

// A module constant: DataTable normalises its columns once per identity of this array.
const COLUMNS: Array<TableColumn<AllowedEntryData>> = [
  {
    key: 'text',
    label: 'Command',
    sortable: true,
    render: (r) => (
      <HorizontalStack gap="gap-2" align="items-baseline" itemSizes={['shrink', 'auto']}>
        <Text tone="inherit" wrap="anywhere" text="">
          <PatternText size="sm" text={r.text} />
          {r.expanded !== undefined && r.expanded !== '' ? <Text block mono size="sm" tone="muted" wrap="anywhere" text={`= ${r.expanded}`} /> : null}
        </Text>
        {r.typed ? <Badge label="typed" variant="default" tone="subtle" title="A typed entry: each placeholder in it accepts only a value of its declared type" /> : null}
      </HorizontalStack>
    ),
  },
  { key: 'shell', label: 'Shell', sortable: true, nowrap: true, render: (r) => <Badge label={r.shell} variant="default" tone="subtle" /> },
  {
    key: 'lifetimeText',
    label: 'Lifetime',
    nowrap: true,
    render: (r) => <Text tone={r.limited ? 'default' : 'muted'} text={r.lifetimeText} />,
    // The same text is in the details of the row: the tooltip is only a shortcut.
    cellTitle: (r) => (r.limitNote === '' ? undefined : r.limitNote),
  },
  {
    // Sorted on the number (seconds, -1 when unknown: the oldest), shown as the text the backend wrote.
    key: 'lastUsedSort',
    label: 'Last used',
    sortable: true,
    nowrap: true,
    render: (r) => <Text tone={r.lastUsedAt === null ? 'muted' : 'default'} text={r.lastUsedText} />,
    cellTitle: (r, ctx) => (r.lastUsedAt === null ? r.lastUsedNote : (ctx?.dates.exact(r.lastUsedAt * 1000) ?? new Date(r.lastUsedAt * 1000).toISOString())),
  },
];

/** The actions column: icon buttons named with their command (a screen reader hears which row), present only where this machine can sign. */
function actionsColumn(begin: (action: EditAction['kind'], rows: AllowedEntryData[]) => void): TableColumn<AllowedEntryData> {
  return {
    key: '_edit',
    // No header text: DataTable right-aligns the actions column and sizes it to its icons by default (a header word would widen it). The buttons carry the names.
    label: '',
    nowrap: true,
    render: (r) => (
      <HorizontalStack gap="gap-1" align="items-center">
        <IconButton icon={<Icon name="pencil" size="xs" />} aria-label={`Change lifetime of ${r.text}`} size="icon-xs" onClick={() => begin('lifetime', [r])} />
        <IconButton icon={<Icon name="trash" size="xs" />} aria-label={`Delete ${r.text}`} size="icon-xs" variant="danger-outline" onClick={() => begin('delete', [r])} />
      </HorizontalStack>
    ),
  };
}

// Default variant (neutral) on purpose: the danger signals (widening, an empty list) are in the confirmation dialog. keepSelection: Cancel in that dialog must not lose the selection.
const BATCH_ACTIONS: Array<{ label: string; action: string; keepSelection: boolean; options?: Array<{ id: string; label: string }>; moreOptions?: Array<{ id: string; label: string }> }> = [
  // The new lifetime is picked in the bar (the same options as the Allow of the Requests page); the dialog opens with it.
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
  /** The signing path (the PIN, the admin key file, the post of the signed policy): the same as the Requests page. */
  api: AllowApi;
  /** Safer mode of the Requests page, read from the browser storage. */
  saferMode: boolean;
  /** A change was signed (or signed and not delivered): the page reads the list again and says what happened. */
  onEdited: (outcome: EditOutcome) => void;
}

/** The body of the tab of one machine: ONE short status line, its problem or empty state, and ONE table. Read-only; every command is text. */
export function AllowedMachineBlock({ machine, rows, needle, sortCol, sortDir, onSortColChange, onSortDirChange, refreshing, api, saferMode, onEdited }: AllowedMachineBlockProps) {
  const total = machine.entries.length;
  const [editing, setEditing] = useState<{ action: EditAction['kind']; rows: AllowedEntryData[]; choice?: LifetimeChoice } | null>(null);
  // The columns are a stable array (DataTable normalises them once per identity): the handler is reached through a ref.
  const beginRef = useRef((action: EditAction['kind'], chosen: AllowedEntryData[]) => setEditing({ action, rows: chosen }));
  const canEdit = machine.canEdit && machine.version !== null;
  const columns = useMemo(() => (canEdit ? [...COLUMNS, actionsColumn((a, r) => beginRef.current(a, r))] : COLUMNS), [canEdit]);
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
              'Delete or change the lifetime of a row with its buttons, or select several rows. Add from a terminal: '
            ) : (
              <>
                {/* One line that says why nothing can be changed here, and where to do it. */}
                <Text size="sm" tone="muted" text={machine.editNote} />
                {' Add from a terminal: '}
              </>
            )}
            <Text mono size="sm" wrap="anywhere" text={machine.fillCommand} />
            {canEdit ? '.' : '. Open a row for the command that withdraws it.'}
          </Text>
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
            expansion={{ $type: 'AllowedEntryDetails' }}
            expansionMode="single"
            renderNode={(_node, ctx) => <AllowedEntryDetails row={ctx['row'] as AllowedEntryData} machine={machine} />}
            {...(canEdit
              ? {
                  selectable: true,
                  batchActions: BATCH_ACTIONS,
                  onBatchAction: (action: string, chosen: AllowedEntryData[], info?: { skipped: AllowedEntryData[]; optionId?: string }) => {
                    // A selected row that left the list (or is hidden by the search) is not acted on: when none is left, say so instead of doing nothing.
                    if (chosen.length === 0) {
                      onEdited({ tone: 'warning', text: 'The selected entries are no longer shown (the list changed, or the search hides them): nothing was changed. Select them again.' });
                      return;
                    }
                    setEditing({ action: action === 'delete' ? 'delete' : 'lifetime', rows: chosen, ...(info?.optionId !== undefined ? { choice: choiceOfBatchOption(info.optionId) } : {}) });
                  },
                }
              : {})}
            expandLabel="Show details"
            collapseLabel="Hide details"
            emptyMessage={`No entry matches "${needle}" on ${machine.name}. Clear the search to see all ${total}.`}
          />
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
      {editing !== null && editing.rows.length > 0 ? (
        <AllowedEditDialog
          key={`${editing.action}:${editing.rows.map((r) => r.key).join('|')}:${editing.choice?.kind ?? ''}:${editing.choice?.customText ?? ''}`}
          {...(editing.choice !== undefined ? { initialChoice: editing.choice } : {})}
          machine={machine}
          rows={editing.rows}
          action={editing.action}
          api={api}
          saferMode={saferMode}
          onClose={() => setEditing(null)}
          onDone={(outcome) => {
            setEditing(null);
            onEdited(outcome);
          }}
        />
      ) : null}
    </VerticalStack>
  );
}
