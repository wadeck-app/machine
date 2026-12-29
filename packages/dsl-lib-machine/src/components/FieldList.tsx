import React from 'react';
import { DataTable, Text, type TableColumn } from '@wadeck-app/dsl-ui';
import { fieldRules, type FieldRule, type InputField } from '@wadeck-app/machine-core/src/inputFields.js';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import { entriesLeft } from '../lib/allowSetFlow.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { FieldsCompact } from './FieldsCompact.js';

// The closed field list of a stdin declaration (MACH-333) on the Requests page: the "Allowed fields" column (the first fields and a count) and the table of the open row.

type Line = FieldRule & Record<string, unknown> & { value: string };

const COLUMNS: Array<TableColumn<Line>> = [
  { key: 'key', label: 'Field', render: (l) => <Text mono size="xs" text={l.key} /> },
  { key: 'rule', label: 'Allowed', wrap: 'words', render: (l) => <Text size="xs" text={l.optional ? `${l.rule}, optional` : l.rule} /> },
];
const VALUE_COLUMN: TableColumn<Line> = { key: 'value', label: 'This request', wrap: 'words', render: (l) => <Text size="xs" wrap="anywhere" text={l.value} /> };

/** Every field of a list; `values` (by field key) adds what one payload holds, "-" when a field is absent. */
export function FieldsTable({ command, fields, values }: { command: string; fields: readonly InputField[]; values?: ReadonlyMap<string, string> }) {
  const rows = fieldRules(fields).map((f): Line => ({ ...f, value: values?.get(f.key) ?? '-' }));
  return <DataTable<Line> ariaLabel={`Fields of ${command}`} rows={rows} columns={values === undefined ? COLUMNS : [...COLUMNS, VALUE_COLUMN]} rowKey="key" />;
}

/** The declarations of a row: the one of a single request, those of the entries of a set that are left to allow. */
function declarationsOf(row: TableRow): InputDeclaration[] {
  const all = row.src.kind === 'set' ? entriesLeft(row.src.item.set.entries).map((e) => e.stdin) : [row.src.row.inputDecl];
  return all.filter((d): d is InputDeclaration => d !== undefined);
}

export const hasFieldList = (row: TableRow): boolean => declarationsOf(row).some((d) => d.fields !== undefined);

function cellOf(row: TableRow, cut: boolean): React.ReactNode {
  const decls = declarationsOf(row);
  const [first] = decls;
  if (first === undefined) {
    // A sample command of an actor without a declaration takes no payload; a real row without one says nothing.
    return row.sample === undefined ? null : <Text mono size="xs" tone="muted" text="No payload" />;
  }
  // Several commands of a set: their lists are not mixed in one cell, the open row has each of them.
  if (decls.length > 1) {
    const listed = decls.filter((d) => d.fields !== undefined).length;
    return <Text size="xs" tone="muted" text={listed === 0 ? `${decls.length} commands take any input (broad)` : `${listed} of ${decls.length} commands with stdin have a field list`} />;
  }
  return first.fields === undefined ? <Text mono size="xs" tone="muted" text={first.format === 'json' ? 'Any JSON (broad)' : 'Any text (broad)'} /> : <FieldsCompact fields={first.fields} cut={cut} />;
}

/** The allowed stdin of each row, all of it monospace; `cut`: a narrow window, each field on one truncated line. */
export const fieldsColumn = (cut: boolean): TableColumn<TableRow> => ({ key: 'fields', label: 'Allowed fields', wrap: 'words', render: (r) => cellOf(r, cut) });
