import React, { useRef, useState } from 'react';
import { Badge, type BadgeVariant, ButtonAction, DataTable, HorizontalStack, Markdown, type TableColumn, Text, Tooltip } from '@wadeck-app/dsl-ui';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import type { SourceError } from '../lib/loadFailure.js';
import { aliasesSummary } from '../lib/aliasesSummary.js';
import { splitHeadline } from '../lib/statusHeadline.js';
import { SourceFailureNotice } from './SourceFailureNotice.js';
import { AliasesDialog } from './AliasesDialog.js';
import { RenameMachineDialog } from './RenameMachineDialog.js';
import { RevokeMachineDialog } from './RevokeMachineDialog.js';
import { useFocusReturn } from './useFocusReturn.js';
import { FocusRoot } from './forks/FocusRoot.js';

/** One row of the Machines list, as the module backend answers it. */
export type MachineTableRow = {
  uuid: string;
  name: string;
  /** This machine: it is never revoked from its own page. */
  self: boolean;
  role: string;
  aliasesText?: string;
  /** Which allow list the machine follows: `admin`, `local` or `not reported` (policy-mode-exposure.md). Absent: read as `not reported`. */
  allowList?: string;
  /** The whole sentence of the row details: the value and where it comes from (or why it is not reported). */
  allowListText?: string;
  reachable?: string;
  /** The state of the probe (`$sources.machines.machines`): self, direct, not-direct or unknown. Absent: the badge is neutral. */
  reachableState?: string;
  receivesNotices?: string;
  listHeldText?: string;
};

export interface MachinesTableProps {
  /** The machines of the page (`$sources.machines.machines`): this machine and the peers it trusts. */
  rows?: MachineTableRow[];
  emptyMessage?: string;
  /**
   * The failed sources of the page (`$ctx.$sourceErrors`): a failed load of `machines` is one alert above the table instead of an empty table.
   * @ctxDefault $sourceErrors
   */
  sourceErrors?: Record<string, SourceError>;
  /**
   * Re-runs the page's sources, so the list is the daemon's own after a revocation. Defaults to the page's `$refresh`.
   * @ctxDefault $refresh
   */
  onRefresh?: (source?: string) => Promise<void>;
}

// Five columns, then one narrow column for the action: whatever the text, the actions stay in view (no sideways scroll, UX reviews 4 and 6). Every cell is ONE line cut at a
// fixed width (the whole text is the tooltip and in the row details): the name, the FIRST alias with "+N" for the others (a machine with several 60-character aliases took the
// room of the actions), and the Reachable headline (it wrapped into three lines when the table was squeezed). The UUID (36 characters), "Receives notices" and "Notice list held"
// are in the row details: as columns they made the table scroll sideways.
const EXPANSION = { $type: 'MachineDetails' };

function AliasesCell({ text }: { text: string }) {
  const { first, more } = aliasesSummary(text);
  return (
    <Tooltip content={text === '' ? undefined : text} maxWidth="md" describe={false}>
      <HorizontalStack gap="gap-1" align="items-center" itemSizes={[undefined, 'auto']}>
        <Text text={first} truncate maxWidth="4xs" />
        {more > 0 && <Text size="xs" tone="muted" text={`+${more}`} />}
      </HorizontalStack>
    </Tooltip>
  );
}

const ALLOW_LIST_VARIANT: Record<string, BadgeVariant> = { admin: 'info', local: 'default', 'not reported': 'warning' };
const REACHABLE_VARIANT: Record<string, BadgeVariant> = { direct: 'success', 'not-direct': 'warning', unknown: 'default', self: 'default' };
// The probe states in one word (the Requests table says the same); a row without a state keeps the headline of the daemon's sentence.
const REACHABLE_LABEL: Record<string, string> = { direct: 'direct', 'not-direct': 'via relay', unknown: 'unknown', self: 'this machine' };
const COLUMNS_BASE: Array<TableColumn<MachineTableRow>> = [
  // The Role column went when Allow list came (at 1024 px the actions were pushed out of view): this machine is marked next to its name, the role is in the row details.
  {
    key: 'name',
    label: 'Name',
    nowrap: true,
    render: (r) => (
      <HorizontalStack gap="gap-1" align="items-center" itemSizes={['shrink', 'auto']}>
        <Text text={r.name} truncate maxWidth="3xs" />
        {r.self && <Tooltip content="this machine"><Text size="xs" tone="muted" text="(this)" /></Tooltip>}
      </HorizontalStack>
    ),
  },
  { key: 'aliasesText', label: 'Aliases', nowrap: true, render: (r) => <AliasesCell text={r.aliasesText ?? ''} /> },
  // One short value (admin, local, not reported): never blank, so a missing value is not read as the default.
  // A badge (the value is one of admin, local, not reported); the sentence of the details is its tooltip. An unknown value is shown as it is.
  { key: 'allowList', label: 'Allow list', nowrap: true, render: (r) => <Badge label={r.allowList ?? 'not reported'} variant={ALLOW_LIST_VARIANT[r.allowList ?? 'not reported'] ?? 'default'} tone="subtle" {...(r.allowListText !== undefined && r.allowListText !== '' ? { title: r.allowListText } : {})} /> },
  // A short headline on one line; the daemon's whole sentence is in the row details.
  { key: 'reachable', label: 'Reachable', nowrap: true, render: (r) => <Badge label={REACHABLE_LABEL[r.reachableState ?? ''] ?? splitHeadline(r.reachable ?? '').headline} variant={REACHABLE_VARIANT[r.reachableState ?? ''] ?? 'default'} tone="subtle" {...((r.reachable ?? '') !== '' ? { title: r.reachable as string } : {})} /> },
];

// The row details: the whole name and aliases (the cells are cut), the uuid, the whole reachability sentence when the cell shows only its headline, and the notice columns
// that are not in the table (an empty value is not listed).
function detailsText(row: MachineTableRow): string {
  const { detail } = splitHeadline(row.reachable ?? '');
  const lines = [`- name: ${row.name}`, `- role: ${row.role}`, `- uuid: ${row.uuid}`];
  if ((row.aliasesText ?? '') !== '') {
    lines.push(`- aliases: ${row.aliasesText ?? ''}`);
  }
  if ((row.allowListText ?? '') !== '') {
    lines.push(`- allow list: ${row.allowListText ?? ''}`);
  }
  if (detail !== '') {
    lines.push(`- reachable: ${row.reachable ?? ''}`);
  }
  if ((row.receivesNotices ?? '') !== '') {
    lines.push(`- receives notices: ${row.receivesNotices}`);
  }
  if ((row.listHeldText ?? '') !== '') {
    lines.push(`- notice list held: ${row.listHeldText}`);
  }
  return lines.join('\n');
}

/**
 * The Machines page: this machine and the peers it trusts, with Rename and Aliases on every row (this machine included) and Revoke on each trusted peer (the network aliases) on every row. Each signs IN THE
 * BROWSER with the admin passphrase asked at every action (admin-ui.md, "Revoke from the page", "Rename and aliases from the page"); the machine that holds the admin key
 * does the rest.
 *
 * @registryCategory composite
 * @registryTags machines revoke rename aliases admin
 */
export function MachinesTable({ rows = [], emptyMessage = 'No machine', sourceErrors, onRefresh }: MachinesTableProps) {
  // The action open and the row it started from: one dialog at a time.
  const [selected, setSelected] = useState<{ action: 'revoke' | 'rename' | 'aliases'; row: MachineTableRow } | null>(null);
  // The name a renamed machine has now (set when the daemon trusts it, used when the dialog closes to find its button again).
  const [renamedTo, setRenamedTo] = useState<string | undefined>(undefined);
  const api = useRef<AllowApi | null>(null);
  const root = useRef<HTMLElement>(null);
  // The dialog gives the focus back to the Revoke button that opened it (to the list when the row is gone), never to the page body.
  const focus = useFocusReturn(root, rows);
  api.current ??= shellAllowApi();

  const columns: Array<TableColumn<MachineTableRow>> = [
    ...COLUMNS_BASE,
    {
      key: '_actions',
      label: '',
      nowrap: true,
      render: (r) => (
        <HorizontalStack gap="gap-2" align="items-center" justify="justify-end">
          <ButtonAction label="Rename" ariaLabel={`Rename ${r.name}`} variant="neutral" size="xs" onClick={() => setSelected({ action: 'rename', row: r })} />
          <ButtonAction label="Aliases" ariaLabel={`Aliases ${r.name}`} variant="neutral" size="xs" onClick={() => setSelected({ action: 'aliases', row: r })} />
          {!r.self && <ButtonAction label="Revoke" ariaLabel={`Revoke ${r.name}`} variant="danger-outline" size="xs" onClick={() => setSelected({ action: 'revoke', row: r })} />}
        </HorizontalStack>
      ),
    },
  ];

  const failure = sourceErrors?.['machines'];
  return (
    <FocusRoot ref={root} testId="machines-root">
      {failure !== undefined && <SourceFailureNotice source="machines" error={failure} onRefresh={onRefresh} />}
      {/* A failed load with nothing to show is the alert above, never the empty message. */}
      {(failure === undefined || rows.length > 0) && (
        <DataTable<MachineTableRow>
          rows={rows}
          rowKey="uuid"
          columns={columns}
          emptyMessage={emptyMessage}
          expansion={EXPANSION}
          expansionMode="multiple"
          renderNode={(_node, ctx) => <Markdown text={detailsText(ctx['row'] as MachineTableRow)} />}
        />
      )}
      {selected?.action === 'revoke' && (
        <RevokeMachineDialog
          row={selected.row}
          api={api.current}
          onClose={() => {
            focus.leave(`Revoke ${selected.row.name}`);
            setSelected(null);
          }}
          onRevoked={() => {
            void onRefresh?.('machines');
          }}
        />
      )}
      {selected?.action === 'rename' && (
        <RenameMachineDialog
          row={selected.row}
          api={api.current}
          onClose={() => {
            // A rename changes the name of the row's buttons: the focus goes to the one it has now, once the list says it.
            focus.leave(`Rename ${selected.row.name}`, renamedTo === undefined ? undefined : `Rename ${renamedTo}`);
            setRenamedTo(undefined);
            setSelected(null);
          }}
          onRenamed={(newName) => {
            setRenamedTo(newName);
            void onRefresh?.('machines');
          }}
        />
      )}
      {selected?.action === 'aliases' && (
        <AliasesDialog
          row={selected.row}
          api={api.current}
          onClose={() => {
            focus.leave(`Aliases ${selected.row.name}`);
            setSelected(null);
          }}
          onChanged={() => {
            void onRefresh?.('machines');
          }}
        />
      )}
    </FocusRoot>
  );
}
