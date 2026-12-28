import React, { useState } from 'react';
import { Badge, ButtonAction, Card, Dialog, HorizontalStack, KeyValueList, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { fieldText, risksOf, type Actor, type ActorMessage, type ActorSampleRow } from '../lib/actorDeclarationSample.js';
import { untilPhrase } from '../lib/allowDialogText.js';
import { ALLOW_LIFETIME_OPTIONS } from '../lib/allowLifetimePref.js';
import { grantEntries } from '../lib/grantBlock.js';
import { choiceOfBatchOption, lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import type { ActorSample } from './actorDeclarationVariant.js';
import { AllowSetRow } from './AllowSetRow.js';
import { CommandCell } from './CommandCell.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { GrantList } from './GrantList.js';
import { LifetimePicker } from './LifetimePicker.js';
import { ShellMark } from './ShellMark.js';

// What a sample actor row shows (MACH-329): its Command cell, its open row and the look-alike of its Allow. Same components as the requests; nothing here signs or calls the backend.

const DECLARED = 'Declared by the tool, not verified. machine checks names, types and limits only.';
const NOT_SIGNED = 'Sample: nothing is signed.';

const messagesWord = (actors: readonly Actor[]): string => {
  const n = actors.reduce((sum, a) => sum + a.messages.length, 0);
  return `${n} ${n === 1 ? 'message' : 'messages'}`;
};

function RiskBadges({ messages }: { messages: readonly ActorMessage[] }) {
  return (
    <>
      {risksOf(messages).map((r) => <Badge key={r.label} label={r.label} variant={r.variant} tone="subtle" />)}
    </>
  );
}

// Two badges at most, as on a refused row (MAX_INLINE_BADGES): the start command, then the worst risk of the fields. The others are in the open row.
// `startShown`: the command of the row is the start command itself, the badge names it; else the badge says what allowing does.
function RowBadges({ sample, startShown }: { sample: ActorSampleRow; startShown: boolean }) {
  const worst = risksOf(sample.actors.flatMap((a) => a.messages))[0];
  return (
    <HorizontalStack wrap align="items-center" gap="gap-1.5">
      <Badge label={startShown ? 'Start command' : 'Runs code'} variant="danger" tone="subtle" title="Runs code: the daemon runs the start command to start the actor as its child process" />
      {worst !== undefined && <Badge label={worst.label} variant={worst.variant} tone="subtle" />}
    </HorizontalStack>
  );
}

export function ActorCommandCell({ row }: { row: TableRow }) {
  const sample = row.sample as ActorSampleRow;
  // A batch reads as a set of commands does: bold name, muted count.
  const set = sample.typeLabel === 'Batch' ? { count: 0, stdinCount: 0, words: messagesWord(sample.actors) } : undefined;
  return (
    <CommandCell text={row.command} {...(set !== undefined ? { set } : {})}>
      <RowBadges sample={sample} startShown={row.command === (sample.actors[0] as Actor).startCommand} />
    </CommandCell>
  );
}

function Fields({ actor, label }: { actor: Actor; label: string }) {
  return <KeyValueList ariaLabel={label} items={actor.messages.map((m) => ({ label: m.name, value: m.fields.map(fieldText).join(', '), mono: true }))} />;
}

const messageKey = (actor: Actor, m: ActorMessage): string => `${actor.name}.${m.name}`;

/** The entries of an actor, ticked like the entries of a set. The start command cannot be unticked. */
function ActorEntries({ actor, sample }: { actor: Actor; sample: ActorSample }) {
  return (
    <VerticalStack as="ul" gap="gap-1.5" ariaLabel={`Entries of ${actor.name}`}>
      <AllowSetRow
        ariaLabel="Start command"
        testId="actor-entry"
        status="new"
        select={{ label: `Select start command of ${actor.name}`, checked: true, disabled: true, onChange: () => undefined, lockedBecause: 'The actor cannot run without its start command.' }}
        lead={<ShellMark shell={actor.shell} />}
        text={<Text mono size="sm" wrap="anywhere" text={actor.startCommand} />}
        badges={<Badge label="Start command" variant="danger" tone="subtle" />}
      />
      {actor.messages.map((m) => (
        <AllowSetRow
          key={m.name}
          ariaLabel={`Message ${m.name}`}
          testId="actor-entry"
          status="new"
          select={{ label: `Select message ${messageKey(actor, m)}`, checked: !sample.off.has(messageKey(actor, m)), disabled: false, onChange: (on) => sample.tick(messageKey(actor, m), on) }}
          lead={<Text mono size="sm" weight="semibold" text={m.name} />}
          text={<Text mono size="xs" tone="muted" wrap="anywhere" text={m.fields.map(fieldText).join(', ')} />}
          badges={<RiskBadges messages={[m]} />}
        />
      ))}
    </VerticalStack>
  );
}

/** The open row of a sample. */
export function ActorDetails({ row, sample }: { row: TableRow; sample: ActorSample }) {
  const actors = (row.sample as ActorSampleRow).actors;
  const shell = { label: 'Shell', value: (actors[0] as Actor).shell, mono: true };
  return (
    <LabelledStack direction="block" contained>
      <VerticalStack gap="gap-2">
        {sample.variant === 'dialog' && <KeyValueList ariaLabel={`Details of ${row.command}`} items={[shell, { label: 'Messages', value: (actors[0] as Actor).messages.map((m) => m.name).join(', '), mono: true }]} />}
        {(sample.variant === 'row' || sample.variant === 'message') && (
          <>
            <KeyValueList ariaLabel={`Details of ${row.command}`} items={[shell, ...(sample.variant === 'message' ? [{ label: 'Start command', value: (actors[0] as Actor).startCommand, mono: true }] : [])]} />
            <Fields actor={actors[0] as Actor} label={`Fields of ${row.command}`} />
          </>
        )}
        {sample.variant === 'batch' && <ActorEntries actor={actors[0] as Actor} sample={sample} />}
        {sample.variant === 'one' && actors.map((a) => (
          <VerticalStack key={a.name} gap="gap-1">
            <HorizontalStack wrap align="items-baseline" gap="gap-2">
              <Text size="sm" weight="semibold" text={a.name} />
              <Text mono size="sm" wrap="anywhere" text={a.startCommand} />
              <Text size="xs" tone="muted" text="start command" />
            </HorizontalStack>
            <Fields actor={a} label={`Fields of ${a.name}`} />
          </VerticalStack>
        ))}
        {sample.variant !== 'dialog' && <Text size="xs" tone="muted" text={DECLARED} />}
      </VerticalStack>
    </LabelledStack>
  );
}

/** What would be signed: per actor, its start command (the block of the real Allow) then its ticked messages. */
function Granted({ rows, sample }: { rows: TableRow[]; sample: ActorSample }) {
  // Several rows of one actor (one per message) are one block.
  const actors = new Map<string, Actor>();
  for (const actor of rows.flatMap((r) => r.sample?.actors ?? [])) {
    const before = actors.get(actor.name);
    actors.set(actor.name, { ...actor, messages: [...(before?.messages ?? []), ...actor.messages] });
  }
  return (
    <>
      {[...actors.values()].map((a) => {
        const messages = a.messages.filter((m) => !sample.off.has(messageKey(a, m)));
        return (
          <VerticalStack key={a.name} gap="gap-1">
            <Text size="xs" tone="muted" text={`Start command of ${a.name}:`} />
            <GrantList machine={(rows[0] as TableRow).to} entries={grantEntries([{ shell: a.shell, command: a.startCommand }])} />
            <Fields actor={{ ...a, messages }} label={`Messages of ${a.name}`} />
          </VerticalStack>
        );
      })}
      <Text size="xs" tone="muted" text={DECLARED} />
    </>
  );
}

const namesOf = (rows: TableRow[]): string => [...new Set(rows.flatMap((r) => r.sample?.actors.map((a) => a.name) ?? []))].join(', ');

/** The look-alike of the Allow dialog, with the key unlocked: no passphrase field, so nothing real can be typed. */
function SampleDialog({ rows, sample, lifetimeId }: { rows: TableRow[]; sample: ActorSample; lifetimeId: string }) {
  const [choice, setChoice] = useState<LifetimeChoice>(() => choiceOfBatchOption(lifetimeId));
  const lifetime = lifetimeInput(choice);
  const now = Math.floor(Date.now() / 1000);
  const words = lifetime.ok ? lifetimeWords(lifetime.limits(now), now) : 'for the lifetime you enter';
  const to = (rows[0] as TableRow).to;
  return (
    <Dialog
      open
      size="lg"
      title={`Allow actor ${namesOf(rows)} on ${to}?`}
      onOpenChange={(open) => !open && sample.ask(null)}
      actions={
        <>
          <ButtonAction label="Cancel" variant="secondary" onClick={() => sample.ask(null)} autoFocus />
          <ButtonAction label="Sign and allow" variant="primary" onClick={() => sample.ask(null)} />
        </>
      }
    >
      <VerticalStack gap="gap-3">
        <Text size="sm" tone="muted" text={NOT_SIGNED} />
        <Granted rows={rows} sample={sample} />
        <LifetimePicker choice={choice} onChange={setChoice} label="How long?" quiet />
        <Text size="sm" text={`Every trusted peer may then send these messages ${untilPhrase(words)}.`} />
      </VerticalStack>
    </Dialog>
  );
}

/** The look-alike of the Allow of one row (RowAllow): a card under the table. One row in the "actor" or "message" shapes; the others use the dialog. */
export function ActorAllow({ sample, lifetimeId }: { sample: ActorSample; lifetimeId: string }) {
  const rows = sample.asking;
  if (rows === null) {
    return null;
  }
  const card = rows.length === 1 && (sample.variant === 'row' || sample.variant === 'message');
  if (!card) {
    return <SampleDialog rows={rows} sample={sample} lifetimeId={lifetimeId} />;
  }
  const label = ALLOW_LIFETIME_OPTIONS.find((o) => o.value === lifetimeId)?.label ?? lifetimeId;
  return (
    <Card padding="sm">
      <VerticalStack gap="gap-2">
        <Text size="sm" text={`Allow actor ${namesOf(rows)} on ${(rows[0] as TableRow).to} for ${label}`} />
        <Granted rows={rows} sample={sample} />
        <HorizontalStack gap="gap-2" align="items-center" wrap>
          <ButtonAction label="Sign and allow" variant="primary" size="sm" onClick={() => sample.ask(null)} />
          <ButtonAction label="Cancel" variant="secondary" size="sm" onClick={() => sample.ask(null)} />
          <Text size="xs" tone="muted" text={NOT_SIGNED} />
        </HorizontalStack>
      </VerticalStack>
    </Card>
  );
}
