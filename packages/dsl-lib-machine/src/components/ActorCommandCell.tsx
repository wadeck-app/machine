import React from 'react';
import { Text } from '@wadeck-app/dsl-ui';
import type { TableRow } from '../lib/requestsTableRows.js';
import { CommandCell } from './CommandCell.js';

const sampleMark = <Text size="xs" tone="muted" text="sample" />;

export function ActorCommandCell({ row }: { row: TableRow }) {
  return <CommandCell text={row.command}>{sampleMark}</CommandCell>;
}
