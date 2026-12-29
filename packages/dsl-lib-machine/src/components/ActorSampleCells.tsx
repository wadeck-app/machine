import React, { useState } from 'react';
import { Badge, ButtonAction, CodeBlock, DataTable, Dialog, HorizontalStack, KeyValueList, Text, VerticalStack, type TableColumn } from '@wadeck-app/dsl-ui';
import { actorHue, ROW_FIELDS, compactRule, fieldLines, tickedMessages, type ActorMessage, type ActorSampleRow, type FieldLine } from '../lib/actorSample.js';
import { untilPhrase } from '../lib/allowDialogText.js';
import { choiceOfBatchOption, lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import type { ActorSample } from './actorSampleVariant.js';
import { AllowSetRow } from './AllowSetRow.js';
import { CommandCell } from './CommandCell.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { LifetimePicker } from './LifetimePicker.js';
import { StdinBadge } from './StdinBadge.js';

// What a sample row with an actor shows (MACH-329): its cells, its open row and the look-alike of its Allow. Nothing here signs or calls the backend.

const NOT_ENFORCED = 'Fields are not enforced yet (sample).';

const sampleOf = (row: TableRow): ActorSampleRow => row.sample as ActorSampleRow;
const firstOf = (row: TableRow): ActorMessage => sampleOf(row).messages[0] as ActorMessage;
const hasFields = (m: ActorMessage): boolean => typeof m.stdin !== 'string' && m.stdin.length > 0;
const linesOf = (m: ActorMessage): FieldLine[] => (typeof m.stdin === 'string' ? [] : fieldLines(m.stdin, m.payload === undefined ? [] : [JSON.parse(m.payload) as Record<string, unknown>]));
const openCount = (messages: readonly ActorMessage[]): number => messages.filter((m) => typeof m.stdin === 'string').length;
const moreFields = (lines: FieldLine[]) => (lines.length > ROW_FIELDS ? <Text size="xs" tone="muted" text={`+${lines.length - ROW_FIELDS} more fields`} /> : null);
const sampleMark = <Text size="xs" tone="muted" text="sample" />;
const noPayload = <Text size="xs" tone="muted" text="No payload" />;

/** An open stdin says so with the badge of its rule; a closed field list and no payload have none. */
function OpenBadge({ message }: { message: ActorMessage }) {
  return typeof message.stdin === 'string' && message.decl !== undefined ? <StdinBadge decl={message.decl} compact /> : null;
}

const RULE_COLUMNS: Array<TableColumn<FieldLine>> = [
  { key: 'key', label: 'Field', render: (l) => <Text mono size="xs" text={l.key} /> },
  { key: 'rule', label: 'Allowed', wrap: 'words', render: (l) => <Text size="xs" text={l.optional ? `${l.rule}, optional` : l.rule} /> },
];
const VALUE_COLUMN: TableColumn<FieldLine> = { key: 'value', label: 'This request', wrap: 'words', render: (l) => <Text size="xs" wrap="anywhere" text={l.value} /> };

/** The closed field list of a message, with this request's values unless it is what gets signed (`rulesOnly`). An open stdin shows its payload, or its badge when signed. */
function Fields({ message, rulesOnly = false }: { message: ActorMessage; rulesOnly?: boolean }) {
  if (typeof message.stdin === 'string') {
    if (rulesOnly) {
      return <OpenBadge message={message} />;
    }
    const text = message.payload as string;
    return <CodeBlock text={message.stdin === 'json' ? JSON.stringify(JSON.parse(text), null, 2) : text} wrap copyable={false} maxHeight="14rem" ariaLabel={`Payload of ${message.command}`} />;
  }
  if (message.stdin.length === 0) {
    return noPayload;
  }
  return <DataTable<FieldLine> ariaLabel={`Fields of ${message.command}`} rows={linesOf(message)} columns={rulesOnly ? RULE_COLUMNS : [...RULE_COLUMNS, VALUE_COLUMN]} rowKey="key" />;
}

/** Variant "dialog": the field table (or the open payload) is read in a dialog opened from the row. */
function FieldsViewer({ message }: { message: ActorMessage }) {
  const [open, setOpen] = useState(false);
  if (typeof message.stdin !== 'string' && message.stdin.length === 0) {
    return noPayload;
  }
  return (
    <HorizontalStack wrap align="items-center" gap="gap-1.5">
      <ButtonAction label={typeof message.stdin === 'string' ? 'Payload' : `Fields (${linesOf(message).length})`} variant="secondary" size="sm" onClick={() => setOpen(true)} />
      {open && (
        <Dialog open size="lg" title={`Stdin of ${message.command}`} onOpenChange={setOpen} actions={<ButtonAction label="Close" variant="secondary" onClick={() => setOpen(false)} />}>
          <Fields message={message} />
        </Dialog>
      )}
    </HorizontalStack>
  );
}

export function ActorCommandCell({ row }: { row: TableRow }) {
  const { variant, messages } = sampleOf(row);
  const first = firstOf(row);
  return (
    <CommandCell text={row.command}>
      {variant === 'chips' && hasFields(first) && (
        <HorizontalStack wrap align="items-center" gap="gap-1">
          {linesOf(first)
            .slice(0, ROW_FIELDS)
            .map((l) => (
              <Badge key={l.key} label={compactRule(l)} variant="default" tone="subtle" size="xs" />
            ))}
          {moreFields(linesOf(first))}
        </HorizontalStack>
      )}
      {variant === 'line' && hasFields(first) && (
        <>
          <Text size="xs" tone="muted" wrap="words" text={linesOf(first).slice(0, ROW_FIELDS).map(compactRule).join(', ')} />
          {moreFields(linesOf(first))}
        </>
      )}
      {variant === 'dialog' && <FieldsViewer message={first} />}
      {(variant === 'chips' || variant === 'line') && first.stdin.length === 0 && noPayload}
      {(variant === 'chips' || variant === 'line' || variant === 'dialog') && <OpenBadge message={first} />}
      {/* A group row counts its open entries: one entry's badge would read as the rule of the whole group. */}
      {variant === 'grouped' && openCount(messages) > 0 && <Text size="xs" tone="muted" text={`${openCount(messages)} with open stdin (broad)`} />}
      {sampleMark}
    </CommandCell>
  );
}

/** The "Actor" column, the only place of a row that names the actor; empty on the real requests. */
export const ACTOR_COLUMN: TableColumn<TableRow> = {
  key: 'actor',
  label: 'Actor',
  nowrap: true,
  render: (r) => (r.sample === undefined ? null : <Badge label={firstOf(r).actor} hue={actorHue(firstOf(r).actor)} />),
};

/** Variant "column": the rules in their own column. */
export const FIELDS_COLUMN: TableColumn<TableRow> = {
  key: 'fields',
  label: 'Allowed fields',
  wrap: 'words',
  render: (r) => {
    if (r.sample === undefined) {
      return null;
    }
    const first = firstOf(r);
    if (typeof first.stdin === 'string') {
      return <Text size="xs" tone="muted" text={first.stdin === 'json' ? 'Any JSON (broad)' : 'Any text (broad)'} />;
    }
    return first.stdin.length === 0 ? (
      noPayload
    ) : (
      <VerticalStack gap="gap-0">
        {linesOf(first)
          .slice(0, ROW_FIELDS)
          .map((l) => (
            <Text key={l.key} size="xs" text={compactRule(l)} />
          ))}
        {moreFields(linesOf(first))}
      </VerticalStack>
    );
  },
};

function Messages({ row, sample }: { row: TableRow; sample: ActorSample }) {
  return (
    <VerticalStack as="ul" gap="gap-1.5" ariaLabel={`Commands ${row.command}`}>
      {sampleOf(row).messages.map((m) => (
        <AllowSetRow
          key={m.command}
          ariaLabel={m.command}
          testId="actor-entry"
          status="new"
          select={{ label: `Select ${m.command}`, checked: !sample.off.has(m.command), disabled: false, onChange: (on) => sample.tick(m.command, on) }}
          lead={null}
          text={<Text mono size="sm" wrap="anywhere" text={m.command} />}
          badges={<OpenBadge message={m} />}
          lines={<Fields message={m} />}
        />
      ))}
    </VerticalStack>
  );
}

/** The open row of a sample. */
export function ActorDetails({ row, sample }: { row: TableRow; sample: ActorSample }) {
  const { variant, messages } = sampleOf(row);
  return (
    <LabelledStack direction="block" contained>
      <VerticalStack gap="gap-2">
        <KeyValueList ariaLabel={`Details of ${row.command}`} items={[{ label: 'Shell', value: row.shell, mono: true }]} />
        {variant === 'grouped' && <Messages row={row} sample={sample} />}
        {variant !== 'grouped' && variant !== 'dialog' && <Fields message={firstOf(row)} />}
        {messages.some(hasFields) && <Text size="xs" tone="muted" text={NOT_ENFORCED} />}
      </VerticalStack>
    </LabelledStack>
  );
}

/** The look-alike of the Allow dialog, with the key unlocked: no passphrase field, so nothing real can be typed. */
function SampleDialog({ rows, sample, lifetimeId }: { rows: TableRow[]; sample: ActorSample; lifetimeId: string }) {
  const [choice, setChoice] = useState<LifetimeChoice>(() => choiceOfBatchOption(lifetimeId));
  const lifetime = lifetimeInput(choice);
  const now = Math.floor(Date.now() / 1000);
  const words = lifetime.ok ? lifetimeWords(lifetime.limits(now), now) : 'for the lifetime you enter';
  const { to, shell } = rows[0] as TableRow;
  const messages = tickedMessages(rows.flatMap((r) => sampleOf(r).messages), sample.off);
  return (
    <Dialog
      open
      size="lg"
      title={`Allow ${messages.length} ${messages.length === 1 ? 'command' : 'commands'} on ${to}?`}
      onOpenChange={(open) => !open && sample.ask(null)}
      actions={
        <>
          <ButtonAction label="Cancel" variant="secondary" onClick={() => sample.ask(null)} autoFocus />
          <ButtonAction label="Sign and allow" variant="primary" onClick={() => sample.ask(null)} />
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

export function ActorAllow({ sample, lifetimeId }: { sample: ActorSample; lifetimeId: string }) {
  return sample.asking === null ? null : <SampleDialog rows={sample.asking} sample={sample} lifetimeId={lifetimeId} />;
}
