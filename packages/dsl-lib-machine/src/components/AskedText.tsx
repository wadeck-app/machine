import React from 'react';
import { Text, Tooltip } from '@wadeck-app/dsl-ui';
import { askedCell } from '../lib/requestsTable.js';
import type { TableRow } from '../lib/requestsTableRows.js';

export function AskedText({ r, now, muted }: { r: TableRow; now: number; muted?: boolean }) {
  const cell = askedCell(r, now);
  return <Tooltip content={cell.title}><Text tone={muted === true ? 'muted' : 'inherit'} size={muted === true ? 'xs' : 'inherit'} text={cell.text} /></Tooltip>;
}
