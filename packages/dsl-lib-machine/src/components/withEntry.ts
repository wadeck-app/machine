import { entryTextOf } from '../lib/genericAllow.js';

// The command of a row as the Allow signs it: the typed entry when the request is a generic one.
export const withEntry = <R extends { shell?: string; command: string; renewal?: unknown; commandTruncated?: boolean }>(row: R): R & { typed?: true } => {
  const entry = entryTextOf(row, 'generic');
  return { ...row, command: entry, ...(entry !== row.command ? { typed: true as const } : {}) };
};
