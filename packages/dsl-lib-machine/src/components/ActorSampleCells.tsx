import React, { useState } from 'react';
import { Badge, ButtonAction, CodeBlock, Dialog, KeyValueList, Text, VerticalStack, type TableColumn } from '@wadeck-app/dsl-ui';
import { actorHue, fieldValues, type ActorMessage } from '../lib/actorSample.js';
import { untilPhrase } from '../lib/allowDialogText.js';
import { choiceOfBatchOption, lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { CommandCell } from './CommandCell.js';
import { FieldsTable } from './FieldList.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { LifetimePicker } from './LifetimePicker.js';
import { StdinBadge } from './StdinBadge.js';

// What a sample row with an actor shows (MACH-329): its cells, its open row and the look-alike of its Allow. Nothing here signs or calls the backend.

const messageOf = (row: TableRow): ActorMessage => row.sample as ActorMessage;
const noPayload = <Text mono size="xs" tone="muted" text="No payload" />;
const sampleMark = <Text size="xs" tone="muted" text="sample" />;

/** The field list of a message, with this request's values unless it is what gets signed (`rulesOnly`). An open stdin shows its payload, or its badge when signed. */
function Fields({ message: { command, decl, payload }, rulesOnly = false }: { message: ActorMessage; rulesOnly?: boolean }) {
  if (decl === undefined) {
    return noPayload;
  }
  if (decl.fields !== undefined) {
    return <FieldsTable command={command} fields={decl.fields} {...(rulesOnly || payload === undefined ? {} : { values: fieldValues(decl.fields, payload) })} />;
  }
  if (rulesOnly) {
    // An open stdin says so with the badge of its rule.
    return <StdinBadge decl={decl} compact />;
  }
  const text = payload as string;
  return <CodeBlock text={decl.format === 'json' ? JSON.stringify(JSON.parse(text), null, 2) : text} wrap copyable={false} maxHeight="14rem" ariaLabel={`Payload of ${command}`} />;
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

/** The open row of a sample. */
export function ActorDetails({ row }: { row: TableRow }) {
  return (
    <LabelledStack direction="block" contained>
      <VerticalStack gap="gap-2">
        <KeyValueList ariaLabel={`Details of ${row.command}`} items={[{ label: 'Shell', value: row.shell, mono: true }]} />
        <Fields message={messageOf(row)} />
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
        <LifetimePicker choice={choice} onChange={setChoice} label="How long?" quiet />
        <Text size="sm" text={`Allowed ${untilPhrase(words)}.`} />
      </VerticalStack>
    </Dialog>
  );
}
