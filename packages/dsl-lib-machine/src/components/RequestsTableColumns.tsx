import React from 'react';
import { lifeLabel, lifeWord } from '@wadeck-app/machine-core/src/lifeStatus.js';
import { Badge, HorizontalStack, Icon, IconButton, Text, Tooltip, VerticalStack, type TableColumn } from '@wadeck-app/dsl-ui';
import { partlyAllowed } from '../lib/allowSetFlow.js';
import { provenanceLabel } from '../lib/setProvenance.js';
import { allowOffReason } from '../lib/allowOffReason.js';
import { askedCell, STATE_LABEL, typeBadge } from '../lib/requestsTable.js';
import { leftText, refusedKey, type TableRow } from '../lib/requestsTableRows.js';
import { rowActionTips, type RowActionKind } from '../lib/rowActionTips.js';
import { rowProgressOf, type RowProgress } from '../lib/rowProgress.js';
import { ACTOR_COLUMN, ActorCommandCell } from './ActorSampleCells.js';
import { fieldsColumn, hasFieldList } from './FieldList.js';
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
  // A set whose policy is signed and not yet installed by its machine (the line above the table says which).
  if (r.src.kind === 'set' && r.src.answered) {
    return <Badge label="Allowing" variant="info" tone="subtle" />;
  }
  if (rp !== undefined) {
    return <Badge label={rp.label} variant={rp.variant} tone="subtle" />;
  }
  const left = r.src.kind === 'held' || r.src.kind === 'set' ? r.src.left : undefined;
  const partly = r.src.kind === 'set' && r.state === 'waiting' ? partlyAllowed(r.src.item.set.entries) : undefined;
  const variant = r.state === 'refused' ? 'default' : r.state === 'answered' ? 'info' : r.expired ? 'danger' : left !== undefined && left <= URGENT_SECONDS ? 'danger' : 'warning';
  return (
    <VerticalStack gap="gap-0.5" align="items-start">
      {/* "Partly allowed (n of m)": the chip keeps the column narrow (the Command column gives way at 1024 px), the count is the line under it and the whole label is its tooltip. */}
      <Badge label={r.expired ? lifeWord('expired') : partly !== undefined ? lifeWord('partly-allowed') : STATE_LABEL[r.state]} variant={variant} tone="subtle" title={partly !== undefined ? lifeLabel({ state: 'partly-allowed', ...partly }) : r.state === 'refused' && !r.expired ? REFUSED_HINT : undefined} />
      {partly !== undefined && !r.expired && <Text size="xs" tone="muted" text={`${partly.done} of ${partly.of} allowed`} />}
      {r.state === 'waiting' && left !== undefined && !r.expired && <Text size="xs" tone="muted" text={leftText(left)} />}
      {/* A set that was not read live (MACH-250): not delivered yet, or as of the last read. */}
      {r.src.kind === 'set' && r.src.item.set.provenance !== undefined && <Text size="xs" tone="muted" text={provenanceLabel(r.src.item.set.provenance, Math.floor(Date.now() / 1000))} />}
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

function AskedText({ r, now, muted }: { r: TableRow; now: number; muted?: boolean }) {
  const cell = askedCell(r, now);
  return <Tooltip content={cell.title}><Text tone={muted === true ? 'muted' : 'inherit'} size={muted === true ? 'xs' : 'inherit'} text={cell.text} /></Tooltip>;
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
            <StateCell r={r} c={c} />
            <AskedText r={r} now={c.now} muted />
          </VerticalStack>
        ) : (
          <StateCell r={r} c={c} />
        ),
    },
    { key: 'from', label: 'From -> To', nowrap: true, render: (r) => <FromToCell r={r} reachability={reachability} /> },
    ...(hasSample ? [ACTOR_COLUMN] : []),
    { key: 'command', label: 'Command', wrap: 'words', render: (r) => (r.sample !== undefined ? <ActorCommandCell row={r} /> : <RequestCommandCell row={r} c={c} />) },
    ...(hasSample || shown.some(hasFieldList) ? [fieldsColumn(narrow)] : []),
    ...(ageInState ? [] : [asked]),
    actionsColumn(c, onAction),
  ];
}
