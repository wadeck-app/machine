import React from 'react';
import { Badge, Text } from '@wadeck-app/dsl-ui';
import { entryTextOf } from '../lib/genericAllow.js';
import { MAX_INLINE_BADGES } from '../lib/requestsTable.js';
import { refusedKey, type TableRow } from '../lib/requestsTableRows.js';
import { toastText } from '../lib/rowProgress.js';
import { BlockedAllowNote } from './BlockedAllowNote.js';
import { CommandCell } from './CommandCell.js';
import type { PendingRequestRow } from './requestRows.js';
import { RowDeliveryNotice } from './RowDeliveryNotice.js';
import { StdinBadge } from './StdinBadge.js';
import type { RequestsTableController } from './useRequestsTable.js';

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

export function RefusedRowBody({ r, c }: { r: TableRow; c: RequestsTableController }) {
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
