import React from 'react';
import { Badge, Text } from '@wadeck-app/dsl-ui';
import { entryTextOf } from '../lib/genericAllow.js';
import { entriesLeft } from '../lib/allowSetFlow.js';
import { timesCaption, MAX_INLINE_BADGES } from '../lib/requestsTable.js';
import { refusedKey, type TableRow } from '../lib/requestsTableRows.js';
import { rowProgressOf, toastText } from '../lib/rowProgress.js';
import { BlockedAllowNote } from './BlockedAllowNote.js';
import { CommandCell } from './CommandCell.js';
import { DetailedNotice } from './DetailedNotice.js';
import { HeldStatusRow } from './HeldStatusRow.js';
import type { PendingRequestRow } from './requestRows.js';
import type { HeldRequestRow } from './requestRows.js';
import { FailedDeliveryNotice } from './FailedDeliveryNotice.js';
import { RowDeliveryNotice } from './RowDeliveryNotice.js';
import { StdinBadge } from './StdinBadge.js';
import type { RequestsTableController } from './useRequestsTable.js';

// The Command cell of a row: the command, how many times it was asked, and under it what the row says of its Allow (progress, delivery, warnings) or why it is not offered.

// The badges of a refused row, 2 at most (word budget): what the Allow signs, the renewal, then the Reported mark.
const refusedBadges = (p: PendingRequestRow): React.ReactNode[] =>
  [
    ...(p.inputDecl !== undefined ? [<StdinBadge key="stdin" decl={p.inputDecl} compact />] : []),
    ...(p.renewal !== undefined ? [<Badge key="renewal" label="Renewal" variant="warning" tone="subtle" />] : []),
    ...(p.note !== undefined
      ? [
          <Badge key="reported" label={p.noteShort ?? 'Reported'} variant="default" tone="subtle" title={p.note} data={{ testid: 'notice-note' }} />,
        ]
      : []),
  ].slice(0, MAX_INLINE_BADGES);

// What the row says of its Allow. The word is in the State cell (RequestsTableColumns); here: the line of a failure or of a policy not delivered, with its buttons and Details.
// A succeeded Allow has no row (it leaves; what it left to say is a line above the table).
function HeldProgressNotice({ h, c }: { h: HeldRequestRow; c: RequestsTableController }) {
  const entry = c.progress.entries[h.id];
  if (entry === undefined) {
    return null;
  }
  const rp = rowProgressOf(entry.record, c.progress.now);
  const rowCanAllow = h.canAllow ?? c.allow?.available === true;
  // A request that ended left the daemon's list (the rows of the page may not have caught up yet); one whose signature or delivery failed is still held: its row comes back.
  const dismiss = { label: 'Dismiss', onClick: () => (entry.record.failed === undefined ? c.a.leaveRow(h.id) : c.progress.dismiss(h.id)) };
  if (rp.kind === 'not-delivered' && entry.record.result !== undefined) {
    return <RowDeliveryNotice api={c.api} result={entry.record.result} onDelivered={() => c.progress.delivered(h.id)} onDismiss={dismiss.onClick} />;
  }
  // Signed, and the delivery failed (the target refused, the base moved, the relay refused): the cause and the next step are in the row, with the action that can work for that cause.
  if (rp.kind === 'not-delivered' && rp.delivery !== undefined) {
    return <FailedDeliveryNotice view={rp.delivery} details={rp.details} onAllowAgain={() => (rowCanAllow ? (c.progress.dismiss(h.id), c.a.refresh(), c.s.setSelected(h)) : c.a.refresh())} onDismiss={dismiss.onClick} />;
  }
  if (rp.kind === 'failed') {
    return <DetailedNotice variant="danger" label={rp.line ?? rp.label} {...(rp.cause !== undefined ? { cause: rp.cause } : {})} details={rp.details.join('\n')} {...(rp.retryable && rowCanAllow ? { action: { label: 'Allow again', onClick: () => c.s.setSelected(h) } } : {})} secondaryAction={dismiss} />;
  }
  return null;
}

function RefusedRowBody({ r, c }: { r: TableRow; c: RequestsTableController }) {
  const src = r.src as Extract<TableRow['src'], { kind: 'refused' }>;
  const p = src.row;
  const keptKey = refusedKey(src.group.machine.uuid, p);
  const kept = c.s.undelivered[keptKey];
  return (
    <CommandCell text={p.command} {...(p.expanded !== undefined ? { expanded: p.expanded } : {})} {...(p.expansionNote !== undefined ? { expansionNote: p.expansionNote } : {})}>
      {kept !== undefined && (
        <RowDeliveryNotice
          api={c.api}
          result={kept}
          onDelivered={() => {
            c.a.say(toastText(entryTextOf(p, 'generic'), src.group.machine.name));
            c.s.setAllowedRefused((prev) => new Set(prev).add(keptKey));
            c.a.refresh();
          }}
          onDismiss={() => c.s.setAllowedRefused((prev) => new Set(prev).add(keptKey))}
        />
      )}
      {kept === undefined && refusedBadges(p)}
      {p.commandTruncated === true && <Text tone="muted" size="xs" text="Truncated: only the first part of the command was reported." />}
      {!r.canAllow && <BlockedAllowNote machine={src.group.machine.name} nextCommand={p.nextCommand} nextWhere={p.nextWhere} />}
    </CommandCell>
  );
}

function CommandBody({ r, c }: { r: TableRow; c: RequestsTableController }) {
  const src = r.src;
  if (src.kind === 'set') {
    const item = src.item;
    const left = entriesLeft(item.set.entries);
    const st = c.setTicks.stateOf(item);
    // A set ticked only in part says so on its row (the open row says which): the box of the row cannot be half ticked, so this line is the partial state.
    const partial = r.state === 'waiting' && item.canAllow && !r.expired && st.state === 'some';
    return (
      <CommandCell text={item.set.name} set={{ count: left.length, total: item.set.entries.length, ...(item.set.tool !== undefined ? { tool: item.set.tool } : {}), stdinCount: left.filter((e) => e.stdin !== undefined).length }}>
        {partial && <Text size="xs" tone="muted" data={{ testid: 'set-row-partial' }} text={`${st.ticked} of ${st.total} ticked`} />}
      </CommandCell>
    );
  }
  if (src.kind === 'held') {
    const h = src.row;
    return (
      <CommandCell text={h.command} {...(h.expanded !== undefined ? { expanded: h.expanded } : {})} {...(h.expansionNote !== undefined ? { expansionNote: h.expansionNote } : {})}>
        {src.answered ? (
          <HeldProgressNotice h={h} c={c} />
        ) : (
          <>
            <HeldStatusRow compact row={h} choiceFlags={[]} />
            {!r.canAllow && <BlockedAllowNote machine={r.to} nextCommand={h.nextCommand} nextWhere={h.nextWhere} />}
          </>
        )}
      </CommandCell>
    );
  }
  return <RefusedRowBody r={r} c={c} />;
}

export function RequestCommandCell({ row, c }: { row: TableRow; c: RequestsTableController }) {
  return (
    <>
      <CommandBody r={row} c={c} />
      {/* How many times it was asked, only when more than once ("x2"): a muted suffix, not a column (the command needs the room). */}
      {timesCaption(row.timesText) !== '' && <Text size="xs" tone="muted" text={timesCaption(row.timesText)} />}
    </>
  );
}
