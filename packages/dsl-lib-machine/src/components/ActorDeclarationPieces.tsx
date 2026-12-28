import React from 'react';
import { Badge, CodeBlock, Collapsible, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { fieldRisk, riskyFields, typeText, WAKE_NOTE, type Actor, type ActorField, type ActorMessage, type Risk, type RiskyField } from '../lib/actorDeclarationSample.js';

// The pieces shared by the variants of the A/B `actor-declaration`.

export function RiskBadge({ risk }: { risk: Risk }) {
  return <Badge label={risk.label} variant={risk.level} />;
}

export function ToolSays({ text }: { text: string }) {
  return (
    <Text block size="sm" tone="muted" text="">
      <Text size="xs" tone="muted" weight="semibold" text="Declared by the tool: " />
      <Text size="sm" tone="muted" italic text={`"${text}"`} />
    </Text>
  );
}

export function Wake({ actor }: { actor: Actor }) {
  return (
    <VerticalStack gap="gap-1">
      <HorizontalStack gap="gap-2" align="items-center" wrap>
        <Badge label="Runs code" variant="danger" />
        <Text weight="semibold" text={`Wake command of ${actor.name}`} />
      </HorizontalStack>
      <CodeBlock text={actor.wakeCommand} wrap ariaLabel={`Wake command of ${actor.name}`} />
      <Text block size="sm" tone="muted" text={WAKE_NOTE} />
    </VerticalStack>
  );
}

/** One field on one line: name, type, required, risk. A risky line is tinted. */
export function FieldLine({ field }: { field: ActorField }) {
  const risk = fieldRisk(field.type);
  return (
    <VerticalStack padding="sm" {...(risk ? { tint: risk.level } : {})}>
      <HorizontalStack gap="gap-2" align="items-baseline" wrap>
        <Text mono weight="semibold" text={field.name} />
        <Text size="sm" text={typeText(field.type)} />
        <Text size="sm" tone="muted" text={field.required ? 'required' : 'optional'} />
        {risk ? <RiskBadge risk={risk} /> : null}
      </HorizontalStack>
    </VerticalStack>
  );
}

function Message({ message }: { message: ActorMessage }) {
  return (
    <VerticalStack gap="gap-1">
      <Text mono weight="bold" text={message.name} />
      <ToolSays text={message.description} />
      <VerticalStack gap="gap-0.5">
        {message.fields.map((f) => <FieldLine key={f.name} field={f} />)}
      </VerticalStack>
    </VerticalStack>
  );
}

function RiskRow({ item }: { item: RiskyField }) {
  return (
    <VerticalStack padding="sm" tint={item.risk.level}>
      <HorizontalStack gap="gap-2" align="items-baseline" wrap>
        <RiskBadge risk={item.risk} />
        <Text mono weight="semibold" text={`${item.actor} . ${item.message} . ${item.field.name}`} />
        <Text size="sm" text={typeText(item.field.type)} />
      </HorizontalStack>
    </VerticalStack>
  );
}

export function RiskList({ actors, level }: { actors: Actor[]; level: Risk['level'] }) {
  return (
    <VerticalStack gap="gap-1">
      {riskyFields(actors, level).map((item) => <RiskRow key={`${item.actor}.${item.message}.${item.field.name}`} item={item} />)}
    </VerticalStack>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function AllMessages({ actors, open }: { actors: Actor[]; open?: boolean }) {
  return (
    <VerticalStack gap="gap-1">
      {actors.map((a) => (
        <Collapsible key={a.name} title={`${a.name}: ${plural(a.messages.length, 'message')} (${a.messages.map((m) => m.name).join(', ')})`} defaultOpen={open ?? false}>
          <VerticalStack gap="gap-3" padding="sm">
            {a.messages.map((m) => <Message key={m.name} message={m} />)}
          </VerticalStack>
        </Collapsible>
      ))}
    </VerticalStack>
  );
}
