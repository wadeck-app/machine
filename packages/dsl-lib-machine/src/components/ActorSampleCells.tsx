import React, { useState } from 'react';
import { Badge, ButtonAction, CodeBlock, Collapsible, Dialog, HorizontalStack, KeyValueList, Text, VerticalStack, type TableColumn } from '@wadeck-app/dsl-ui';
import { describeInput } from '@wadeck-app/machine-webcrypto';
import { payloadBlock, payloadExcerpt, payloadSummary, tickedMessages, type ActorMessage, type ActorSampleRow } from '../lib/actorSample.js';
import { untilPhrase } from '../lib/allowDialogText.js';
import { grantEntries } from '../lib/grantBlock.js';
import { choiceOfBatchOption, lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import type { ActorSample } from './actorSampleVariant.js';
import { AllowSetRow } from './AllowSetRow.js';
import { CommandCell } from './CommandCell.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { GrantList } from './GrantList.js';
import { LifetimePicker } from './LifetimePicker.js';
import { StdinBadge } from './StdinBadge.js';

// What a sample row with an actor shows (MACH-329): its cells, its open row and the look-alike of its Allow. Same components as the requests; nothing here signs or calls the backend.

const CHECKED = 'machine checks the command, the payload size, its characters and that JSON parses. The actor checks the content.';

const sampleOf = (row: TableRow): ActorSampleRow => row.sample as ActorSampleRow;
const firstOf = (row: TableRow): ActorMessage => sampleOf(row).messages[0] as ActorMessage;

const actorBadge = (actor: string) => <Badge label={`actor: ${actor}`} variant="info" tone="subtle" />;
const sampleMark = <Text size="xs" tone="muted" text="sample" />;

function StdinRule({ message }: { message: ActorMessage }) {
  return message.stdin === undefined ? null : <StdinBadge decl={message.stdin.rule} compact />;
}

function Payload({ message }: { message: ActorMessage }) {
  if (message.stdin === undefined) {
    return <Text size="xs" tone="muted" text="No stdin payload." />;
  }
  const { text, cutNote } = payloadBlock(message.stdin);
  return (
    <VerticalStack gap="gap-1" data-testid="actor-payload">
      <CodeBlock text={text} wrap copyable={false} maxHeight="14rem" ariaLabel={`Payload of ${message.command}`} />
      {cutNote !== undefined && <Text size="xs" tone="muted" text={cutNote} />}
    </VerticalStack>
  );
}

/** Variant "viewer": the payload is read in a dialog opened from the row. */
function PayloadViewer({ message }: { message: ActorMessage }) {
  const [open, setOpen] = useState(false);
  if (message.stdin === undefined) {
    return <Text size="xs" tone="muted" text={`For ${message.actor}, no payload`} />;
  }
  return (
    <HorizontalStack wrap align="items-center" gap="gap-1.5">
      <ButtonAction label={`Payload for ${message.actor} (${payloadSummary(message)})`} variant="secondary" size="sm" onClick={() => setOpen(true)} />
      <StdinRule message={message} />
      {open && (
        <Dialog open size="lg" title={`Payload of ${message.command}`} onOpenChange={setOpen} actions={<ButtonAction label="Close" variant="secondary" onClick={() => setOpen(false)} />}>
          <Payload message={message} />
        </Dialog>
      )}
    </HorizontalStack>
  );
}

export function ActorCommandCell({ row }: { row: TableRow }) {
  const { variant, messages } = sampleOf(row);
  const first = firstOf(row);
  if (variant === 'grouped') {
    const stdinCount = messages.filter((m) => m.stdin !== undefined).length;
    return (
      <CommandCell text={`actor: ${first.actor}`} set={{ count: messages.length, stdinCount }}>
        {sampleMark}
      </CommandCell>
    );
  }
  return (
    <CommandCell text={first.command}>
      {variant === 'badges' && (
        <HorizontalStack wrap align="items-center" gap="gap-1.5">
          {actorBadge(first.actor)}
          <StdinRule message={first} />
        </HorizontalStack>
      )}
      {variant === 'from' && (
        <>
          <Text mono size="xs" tone="muted" wrap="anywhere" text={payloadExcerpt(first)} />
          <StdinRule message={first} />
        </>
      )}
      {variant === 'columns' && <StdinRule message={first} />}
      {variant === 'viewer' && <PayloadViewer message={first} />}
      {sampleMark}
    </CommandCell>
  );
}

/** Variant "from": the line under From -> To. */
export function ActorSender({ row }: { row: TableRow }) {
  return row.sample?.variant === 'from' ? actorBadge(firstOf(row).actor) : null;
}

/** Variant "columns": one narrow column before Command (two wrapped the badges at 1024 px); empty on the real requests. */
export const ACTOR_COLUMNS: Array<TableColumn<TableRow>> = [
  {
    key: 'actor',
    label: 'Actor and payload',
    render: (r) =>
      r.sample === undefined ? null : (
        <VerticalStack gap="gap-1">
          <Text text={firstOf(r).actor} />
          <Text size="xs" tone="muted" text={payloadSummary(firstOf(r))} />
        </VerticalStack>
      ),
  },
];

function Messages({ row, sample }: { row: TableRow; sample: ActorSample }) {
  return (
    <VerticalStack as="ul" gap="gap-1.5" ariaLabel={`Commands of ${row.command}`}>
      {sampleOf(row).messages.map((m) => (
        <AllowSetRow
          key={m.command}
          ariaLabel={m.command}
          testId="actor-entry"
          status="new"
          select={{ label: `Select ${m.command}`, checked: !sample.off.has(m.command), disabled: false, onChange: (on) => sample.tick(m.command, on) }}
          lead={null}
          text={<Text mono size="sm" wrap="anywhere" text={m.command} />}
          badges={<StdinRule message={m} />}
          {...(m.stdin !== undefined ? { lines: <Collapsible title={`Payload (${payloadSummary(m)})`}>{<Payload message={m} />}</Collapsible> } : {})}
        />
      ))}
    </VerticalStack>
  );
}

/** The open row of a sample. */
export function ActorDetails({ row, sample }: { row: TableRow; sample: ActorSample }) {
  const { variant } = sampleOf(row);
  const first = firstOf(row);
  const facts = [
    { label: 'Actor', value: first.actor, mono: true },
    { label: 'Shell', value: row.shell, mono: true },
    ...(variant === 'grouped' ? [] : [{ label: 'Stdin rule', value: first.stdin === undefined ? 'none' : describeInput(first.stdin.rule) }, { label: 'Payload', value: payloadSummary(first) }]),
  ];
  return (
    <LabelledStack direction="block" contained>
      <VerticalStack gap="gap-2">
        <KeyValueList ariaLabel={`Details of ${row.command}`} items={facts} />
        {variant === 'grouped' && <Messages row={row} sample={sample} />}
        {variant !== 'grouped' && variant !== 'viewer' && <Payload message={first} />}
        <Text size="xs" tone="muted" text={CHECKED} />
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
  const to = (rows[0] as TableRow).to;
  const messages = tickedMessages(rows.flatMap((r) => sampleOf(r).messages), sample.off);
  const actors = [...new Set(messages.map((m) => m.actor))].join(', ');
  return (
    <Dialog
      open
      size="lg"
      title={`Allow ${messages.length} ${messages.length === 1 ? 'command' : 'commands'} of actor ${actors} on ${to}?`}
      onOpenChange={(open) => !open && sample.ask(null)}
      actions={
        <>
          <ButtonAction label="Cancel" variant="secondary" onClick={() => sample.ask(null)} autoFocus />
          <ButtonAction label="Sign and allow" variant="primary" onClick={() => sample.ask(null)} />
        </>
      }
    >
      <VerticalStack gap="gap-3">
        <Text size="sm" tone="muted" text="Sample: nothing is signed." />
        <GrantList machine={to} entries={grantEntries(messages.map((m) => ({ shell: (rows[0] as TableRow).shell, command: m.command, ...(m.stdin !== undefined ? { input: m.stdin.rule } : {}) })))} />
        <LifetimePicker choice={choice} onChange={setChoice} label="How long?" quiet />
        {/* The entry accepts any payload within its rule, not only the one of this request. */}
        <Text size="sm" text={`Any payload within the stdin rule is accepted ${untilPhrase(words)}.`} />
      </VerticalStack>
    </Dialog>
  );
}

export function ActorAllow({ sample, lifetimeId }: { sample: ActorSample; lifetimeId: string }) {
  return sample.asking === null ? null : <SampleDialog rows={sample.asking} sample={sample} lifetimeId={lifetimeId} />;
}
