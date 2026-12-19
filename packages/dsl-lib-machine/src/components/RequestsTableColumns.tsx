import React from 'react';
import { Badge, ColumnHelpers, Icon, Text, Tooltip, VerticalStack, type TableColumn } from '@wadeck-app/dsl-ui';
import { askedCell, STATE_LABEL, typeBadge } from '../lib/requestsTable.js';
import { leftText, refusedKey, type TableRow } from '../lib/requestsTableRows.js';
import { rowProgressOf, type RowProgress } from '../lib/rowProgress.js';
import { MachineName } from './MachineName.js';
import { RequestCommandCell } from './RequestCommandCell.js';
import type { RequestsTableController } from './useRequestsTable.js';

const URGENT_SECONDS = 30;
// What the Refused badge means, in one sentence: nobody waits on these, Allow only changes the list for the next call.
const REFUSED_HINT = 'Tried to run, not in the allowed list. Nobody waits. Allow adds it for next time.';

type Reachability = Record<string, { state: string; text: string }> | undefined;

// What the row says of its Allow, as the word of the State cell (the line under the command is RequestCommandCell).
function progressOf(r: TableRow, c: RequestsTableController): RowProgress | undefined {
  if (r.src.kind === 'refused') {
    const result = c.s.undelivered[refusedKey(r.src.group.machine.uuid, r.src.row)];
    return result === undefined ? undefined : rowProgressOf({ machineName: result.target.name, held: false, startedAt: 0, signed: true, timedOut: false, result, finishedAt: 0 }, 0);
  }
  const entry = r.src.kind === 'held' ? c.progress.entries[r.src.row.id] : undefined;
  return entry === undefined ? undefined : rowProgressOf(entry.record, c.progress.now);
}

function StateCell({ r, c }: { r: TableRow; c: RequestsTableController }) {
  // An Allow in progress or ended on this row: its word replaces the state ("Signing", "Not delivered", "Not signed"), nothing else.
  const rp = progressOf(r, c);
  if (rp !== undefined) return <Badge label={rp.label} variant={rp.variant} tone="subtle" />;
  const left = r.src.kind === 'held' || r.src.kind === 'set' ? r.src.left : undefined;
  const variant = r.state === 'refused' ? 'default' : r.state === 'answered' ? 'info' : r.expired ? 'danger' : left !== undefined && left <= URGENT_SECONDS ? 'danger' : 'warning';
  return (
    <VerticalStack gap="gap-0.5" align="items-start">
      <Badge label={r.expired ? 'Expired' : STATE_LABEL[r.state]} variant={variant} tone="subtle" title={r.state === 'refused' && !r.expired ? REFUSED_HINT : undefined} />
      {r.state === 'waiting' && left !== undefined && !r.expired && <Text size="xs" tone="muted" text={leftText(left)} />}
    </VerticalStack>
  );
}

function FromToCell({ r, reachability }: { r: TableRow; reachability: Reachability }) {
  const reach = r.src.kind === 'held' && r.src.row.machine !== undefined ? reachability?.[r.src.row.machine.uuid] : undefined;
  return (
    <VerticalStack gap="gap-0.5" align="items-start">
      {/* Two lines: who asked, then toward whom. The column stays narrow so the command keeps its room at 1024 px. */}
      <Text block tone="inherit" wrap="never" text="">
        <MachineName name={r.from} />
      </Text>{' '}
      <Text block tone="inherit" wrap="never" text="">
        <Text text="->" tone="muted" /> <MachineName name={r.to} />
      </Text>
      {/* Only a channel that is NOT direct is worth a badge (via relay, unknown): a direct one is the normal case and says nothing. */}
      {reach !== undefined && reach.state !== 'direct' && <Badge label={reach.state === 'not-direct' ? 'via relay' : 'unknown'} variant={reach.state === 'not-direct' ? 'warning' : 'default'} tone="subtle" title={`Reachability: ${reach.text}`} />}
    </VerticalStack>
  );
}

// The Type column tells a single request from a set: while no set is in the table it would say "Single" on every row and cost the command 76 px (at 1024 px that was the Command wrapping and the Actions cut off).
const typeColumn: TableColumn<TableRow> = {
  key: 'typeLabel',
  label: 'Type',
  nowrap: true,
  // A badge with one word (an icon was not understood); the full sentence is its tooltip.
  render: (r) => <Badge label={typeBadge(r.isSet ? 'set' : 'single')} variant={r.isSet ? 'primary' : 'default'} tone="subtle" title={r.typeLabel} />,
};

export function requestsTableColumns(c: RequestsTableController, reachability: Reachability): Array<TableColumn<TableRow>> {
  return [
    ...(c.rows.some((r) => r.isSet) ? [typeColumn] : []),
    { key: 'stateRank', label: 'State', nowrap: true, sortable: true, render: (r) => <StateCell r={r} c={c} /> },
    { key: 'from', label: 'From -> To', nowrap: true, render: (r) => <FromToCell r={r} reachability={reachability} /> },
    { key: 'command', label: 'Command', wrap: 'words', render: (r) => <RequestCommandCell row={r} c={c} /> },
    {
      key: 'asked',
      label: 'Asked',
      nowrap: true,
      sortable: true,
      render: (r) => {
        const cell = askedCell(r, c.now);
        return <Tooltip content={cell.title}><Text tone="inherit" text={cell.text} /></Tooltip>;
      },
    },
    ColumnHelpers.actions<TableRow>([
      { label: 'Allow', icon: <Icon name="check" size="sm" />, variant: 'primary', action: 'allow', condition: 'showAllow', enabledWhen: 'allowable', disabledReason: 'Allow is not offered for this request: it ended, or this machine cannot sign for the machine that holds it' },
      { label: c.a.extensionReady ? 'Allow' : 'Review', icon: <Icon name={c.a.extensionReady ? 'check' : 'list-checks'} size="sm" />, variant: 'primary', action: 'review', condition: 'showReview', enabledWhen: 'reviewable', disabledReason: 'Review is not offered for this set: it ended, or this machine cannot sign for the machine that holds it' },
      { label: 'Dismiss', icon: <Icon name="trash" size="sm" />, variant: 'ghost', action: 'dismiss', condition: 'showDismiss' },
      { label: 'Deny', icon: <Icon name="x" size="sm" />, variant: 'danger-outline', action: 'deny', condition: 'showDeny', enabledWhen: 'denyable', disabledReason: 'The request ended: nobody waits for an answer' },
    ]),
  ];
}
