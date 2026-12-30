import React from 'react';
import { rowProgressOf } from '../lib/rowProgress.js';
import { DetailedNotice } from './DetailedNotice.js';
import { FailedDeliveryNotice } from './FailedDeliveryNotice.js';
import type { HeldRequestRow } from './requestRows.js';
import { RowDeliveryNotice } from './RowDeliveryNotice.js';
import type { RequestsTableController } from './useRequestsTable.js';

// What the row says of its Allow. The word is in the State cell (RequestsTableColumns); here: the line of a failure or of a policy not delivered, with its buttons and Details.
// A succeeded Allow has no row (it leaves; what it left to say is a line above the table).
export function HeldProgressNotice({ h, c }: { h: HeldRequestRow; c: RequestsTableController }) {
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
