import React from 'react';
import { Badge, HorizontalStack, Icon, IconButton, VerticalStack, type TableColumn } from '@wadeck-app/dsl-ui';
import { allowOffReason } from '../lib/allowOffReason.js';
import { typeBadge } from '../lib/requestsTable.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { rowActionTips, type RowActionKind } from '../lib/rowActionTips.js';
import { ActorCommandCell } from './ActorCommandCell.js';
import { ACTOR_COLUMN } from './ActorSampleCells.js';
import { AskedText } from './AskedText.js';
import { fieldsColumn, hasFieldList } from './FieldList.js';
import { RequestCommandCell } from './RequestCommandCell.js';
import { RequestFromToCell, type Reachability } from './RequestFromToCell.js';
import { RequestStateCell } from './RequestStateCell.js';
import type { RequestsTableController } from './useRequestsTable.js';

// The Type column tells a single request from a set: while no set is in the table it would say "Single" on every row and cost the command 76 px (at 1024 px that was the Command wrapping and the Actions cut off).
const typeColumn: TableColumn<TableRow> = {
  key: 'typeLabel',
  label: 'Type',
  nowrap: true,
  // A badge with one word (an icon was not understood); the full sentence is its tooltip.
  render: (r) => <Badge label={typeBadge(r.isSet ? 'set' : 'single')} variant={r.isSet ? 'primary' : 'default'} tone="subtle" title={r.typeLabel} />,
};

const DENY_OFF = 'The request ended: nobody waits for an answer';

const kindOf = (r: TableRow): RowActionKind => (r.src.kind === 'refused' ? (r.showDismiss ? 'notice' : 'refused') : r.src.kind);

// The Actions column. The standard actions column of the DataTable gives an icon only its name as tooltip; here every icon says what it DOES (rowActionTips), with the same IconButton, the same size and
// the same variants as that column: Deny and Dismiss never show on the same row, so they take the same slot with the same look (a cross, outlined) and differ by their tooltip.
function actionsColumn(c: RequestsTableController, onAction: (action: string, row: TableRow) => void): TableColumn<TableRow> {
  return {
    key: '_actions',
    label: 'Actions',
    isActions: true,
    nowrap: true,
    render: (r) => {
      const tips = r.sample === undefined ? rowActionTips(kindOf(r)) : { ...rowActionTips(kindOf(r)), allow: 'Sample: opens the Allow, signs nothing' };
      const button = (label: string, icon: 'check' | 'x' | 'archive', variant: 'primary' | 'danger-outline', action: string, tip: string, off?: string) => (
        <IconButton key={action} icon={<Icon name={icon} size="sm" />} aria-label={label} variant={variant} size="icon-xs" disabled={off !== undefined} tooltip={off ?? tip} onClick={() => onAction(action, r)} />
      );
      return (
        <HorizontalStack align="items-center" justify="justify-end" gap="gap-1">
          {r.showAllow && button('Allow', 'check', 'primary', 'allow', tips.allow, r.allowable ? undefined : allowOffReason({ expired: r.expired, isSet: r.isSet, canAllow: r.canAllow, to: r.to, allowOff: r.allowOff, src: r.src }))}
          {r.showDismiss && tips.dismiss !== undefined && button('Dismiss', 'x', 'danger-outline', 'dismiss', tips.dismiss)}
          {/* A refused row has nobody to refuse: its button HIDES the row (T5, Q7), named and drawn as such so it is never read as a refusal. The action id stays 'deny'. */}
          {r.showDeny && tips.deny !== undefined && (r.src.kind === 'refused' ? button('Hide', 'archive', 'danger-outline', 'deny', tips.deny) : button('Deny', 'x', 'danger-outline', 'deny', tips.deny, r.denyable ? undefined : r.sample !== undefined ? 'Sample: nothing to deny' : DENY_OFF))}
        </HorizontalStack>
      );
    },
  };
}

/** `narrow`: no Asked column (the Actions would be cut off), the age is a line of the State cell; the rows stay sorted by it. */
export function requestsTableColumns(c: RequestsTableController, reachability: Reachability, shown: readonly TableRow[] = [], onAction = c.a.onAction, narrow = false): Array<TableColumn<TableRow>> {
  const hasSample = shown.some((r) => r.sample !== undefined);
  // With the Actor column only: without it the Asked column has its room.
  const ageInState = narrow && hasSample;
  const asked: TableColumn<TableRow> = { key: 'asked', label: 'Asked', nowrap: true, sortable: true, render: (r) => <AskedText r={r} now={c.now} /> };
  return [
    ...([...c.rows, ...shown].some((r) => r.isSet) ? [typeColumn] : []),
    {
      key: 'stateRank',
      label: 'State',
      nowrap: true,
      sortable: true,
      render: (r) =>
        ageInState ? (
          <VerticalStack gap="gap-0.5" align="items-start">
            <RequestStateCell r={r} c={c} />
            <AskedText r={r} now={c.now} muted />
          </VerticalStack>
        ) : (
          <RequestStateCell r={r} c={c} />
        ),
    },
    { key: 'from', label: 'From -> To', nowrap: true, render: (r) => <RequestFromToCell r={r} reachability={reachability} /> },
    ...(hasSample ? [ACTOR_COLUMN] : []),
    { key: 'command', label: 'Command', wrap: 'words', render: (r) => (r.sample !== undefined ? <ActorCommandCell row={r} /> : <RequestCommandCell row={r} c={c} />) },
    ...(hasSample || shown.some(hasFieldList) ? [fieldsColumn(narrow)] : []),
    ...(ageInState ? [] : [asked]),
    actionsColumn(c, onAction),
  ];
}
