import React, { useState } from 'react';
import { Badge, ButtonAction, CodeBlock, DataTable, Dialog, KeyValueList, Text, VerticalStack, type TableColumn } from '@wadeck-app/dsl-ui';
import { parseJsonObject } from '@wadeck-app/machine-core/src/isRecord.js';
import { actorHue, ROW_FIELDS, compactRule, fieldLines, type ActorMessage, type FieldLine } from '../lib/actorSample.js';
import { untilPhrase } from '../lib/allowDialogText.js';
import { choiceOfBatchOption, lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { CommandCell } from './CommandCell.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { LifetimePicker } from './LifetimePicker.js';
import { StdinBadge } from './StdinBadge.js';

// What a sample row with an actor shows (MACH-329): its cells, its open row and the look-alike of its Allow. Nothing here signs or calls the backend.

const NOT_ENFORCED = 'Fields are not enforced yet (sample).';

const messageOf = (row: TableRow): ActorMessage => row.sample as ActorMessage;
const hasFields = (m: ActorMessage): boolean => typeof m.stdin !== 'string' && m.stdin.length > 0;
const linesOf = (m: ActorMessage): FieldLine[] => (typeof m.stdin === 'string' ? [] : fieldLines(m.stdin, m.payload === undefined ? [] : [parseJsonObject(m.payload, 'the sample payload')]));
const sampleMark = <Text size="xs" tone="muted" text="sample" />;
const noPayload = <Text mono size="xs" tone="muted" text="No payload" />;

const RULE_COLUMNS: Array<TableColumn<FieldLine>> = [
  { key: 'key', label: 'Field', render: (l) => <Text mono size="xs" text={l.key} /> },
  { key: 'rule', label: 'Allowed', wrap: 'words', render: (l) => <Text size="xs" text={l.optional ? `${l.rule}, optional` : l.rule} /> },
];
const VALUE_COLUMN: TableColumn<FieldLine> = { key: 'value', label: 'This request', wrap: 'words', render: (l) => <Text size="xs" wrap="anywhere" text={l.value} /> };

/** The closed field list of a message, with this request's values unless it is what gets signed (`rulesOnly`). An open stdin shows its payload, or its badge when signed. */
function Fields({ message, rulesOnly = false }: { message: ActorMessage; rulesOnly?: boolean }) {
  if (typeof message.stdin === 'string') {
    if (rulesOnly) {
      // An open stdin says so with the badge of its rule.
      return message.decl === undefined ? null : <StdinBadge decl={message.decl} compact />;
    }
    const text = message.payload as string;
    return <CodeBlock text={message.stdin === 'json' ? JSON.stringify(JSON.parse(text), null, 2) : text} wrap copyable={false} maxHeight="14rem" ariaLabel={`Payload of ${message.command}`} />;
  }
  if (message.stdin.length === 0) {
    return noPayload;
  }
  return <DataTable<FieldLine> ariaLabel={`Fields of ${message.command}`} rows={linesOf(message)} columns={rulesOnly ? RULE_COLUMNS : [...RULE_COLUMNS, VALUE_COLUMN]} rowKey="key" />;
}

export function ActorCommandCell({ row }: { row: TableRow }) {
  return <CommandCell text={row.command}>{sampleMark}</CommandCell>;
}

/** The "Actor" column, the only place of a row that names the actor; empty on the real requests. */
export const ACTOR_COLUMN: TableColumn<TableRow> = {
  key: 'actor',
  label: 'Actor',
  nowrap: true,
  render: (r) => (r.sample === undefined ? null : <Badge label={r.sample.actor} hue={actorHue(r.sample.actor)} />),
};

/** The allowed stdin of a sample row, all of it monospace. */
export const FIELDS_COLUMN: TableColumn<TableRow> = {
  key: 'fields',
  label: 'Allowed fields',
  wrap: 'words',
  render: (r) => {
    const message = r.sample;
    if (message === undefined) {
      return null;
    }
    if (typeof message.stdin === 'string') {
      return <Text mono size="xs" tone="muted" text={message.stdin === 'json' ? 'Any JSON (broad)' : 'Any text (broad)'} />;
    }
    if (message.stdin.length === 0) {
      return noPayload;
    }
    const lines = linesOf(message);
    return (
      <VerticalStack gap="gap-0">
        {lines.slice(0, ROW_FIELDS).map((l) => (
          <Text key={l.key} mono size="xs" text={compactRule(l)} />
        ))}
        {lines.length > ROW_FIELDS && <Text mono size="xs" tone="muted" text={`+${lines.length - ROW_FIELDS} more fields`} />}
      </VerticalStack>
    );
  },
};

/** The open row of a sample. */
export function ActorDetails({ row }: { row: TableRow }) {
  const message = messageOf(row);
  return (
    <LabelledStack direction="block" contained>
      <VerticalStack gap="gap-2">
        <KeyValueList ariaLabel={`Details of ${row.command}`} items={[{ label: 'Shell', value: row.shell, mono: true }]} />
        <Fields message={message} />
        {hasFields(message) && <Text size="xs" tone="muted" text={NOT_ENFORCED} />}
      </VerticalStack>
    </LabelledStack>
  );
}

/** The look-alike of the Allow dialog, with the key unlocked: no passphrase field, so nothing real can be typed. */
export function ActorAllow({ rows, onClose, lifetimeId }: { rows: TableRow[]; onClose: () => void; lifetimeId: string }) {
  const [choice, setChoice] = useState<LifetimeChoice>(() => choiceOfBatchOption(lifetimeId));
  const lifetime = lifetimeInput(choice);
  const now = Math.floor(Date.now() / 1000);
  const words = lifetime.ok ? lifetimeWords(lifetime.limits(now), now) : 'for the lifetime you enter';
  const { to, shell } = rows[0] as TableRow;
  const messages = rows.map(messageOf);
  return (
    <Dialog
      open
      size="lg"
      title={`Allow ${messages.length} ${messages.length === 1 ? 'command' : 'commands'} on ${to}?`}
      onOpenChange={(open) => !open && onClose()}
      actions={
        <>
          <ButtonAction label="Cancel" variant="secondary" onClick={onClose} autoFocus />
          <ButtonAction label="Sign and allow" variant="primary" onClick={onClose} />
        </>
      }
    >
      <VerticalStack gap="gap-3">
        <Text size="sm" tone="muted" text={`Sample: nothing is signed. Shell: ${shell}`} />
        {messages.map((m) => (
          <VerticalStack key={m.command} gap="gap-1" align="items-start">
            <Text mono size="sm" wrap="anywhere" text={m.command} />
            <Fields message={m} rulesOnly />
          </VerticalStack>
        ))}
        {messages.some(hasFields) && <Text size="sm" text={NOT_ENFORCED} />}
        <LifetimePicker choice={choice} onChange={setChoice} label="How long?" quiet />
        <Text size="sm" text={`Allowed ${untilPhrase(words)}.`} />
      </VerticalStack>
    </Dialog>
  );
}
