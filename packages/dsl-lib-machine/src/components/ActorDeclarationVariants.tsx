import React, { useState } from 'react';
import { Badge, ButtonAction, Card, DataTable, HorizontalStack, Stepper, Tabs, Text, VerticalStack, type TableColumn } from '@wadeck-app/dsl-ui';
import { fieldRisk, riskyFields, typeText, WAKE_NOTE, type Actor, type ActorField, type ActorMessage } from '../lib/actorDeclarationSample.js';
import { AllMessages, FieldLine, RiskBadge, RiskList, ToolSays, Wake } from './ActorDeclarationPieces.js';

// The five variants of the A/B `actor-declaration` (see actorDeclarationVariant.ts). Standard dsl-ui components only.

export function RiskFirst({ actors }: { actors: Actor[] }) {
  const broad = riskyFields(actors, 'danger').length;
  const large = riskyFields(actors, 'warning').length;
  return (
    <VerticalStack gap="gap-4">
      <VerticalStack gap="gap-2">
        <Text block heading={3} weight="bold" text={`1. Code that will run (${actors.length})`} />
        {actors.map((a) => <Wake key={a.name} actor={a} />)}
      </VerticalStack>
      <VerticalStack gap="gap-2">
        <Text block heading={3} weight="bold" text={`2. Fields that accept almost anything (${broad})`} />
        <RiskList actors={actors} level="danger" />
      </VerticalStack>
      <VerticalStack gap="gap-2">
        <Text block heading={3} weight="bold" text={`3. Large limits (${large})`} />
        <RiskList actors={actors} level="warning" />
      </VerticalStack>
      <VerticalStack gap="gap-2">
        <Text block heading={3} weight="bold" text="All messages and fields" />
        <Text block size="sm" tone="muted" text="Message descriptions are declared by the tool and not verified." />
        <AllMessages actors={actors} />
      </VerticalStack>
    </VerticalStack>
  );
}

interface FieldRow extends Record<string, unknown> {
  id: string;
  /** Empty on the following rows of the same message: the name is not repeated. */
  message: string;
  description: string;
  field: ActorField;
}

const rowsOf = (actor: Actor): FieldRow[] =>
  actor.messages.flatMap((m) => m.fields.map((field, i) => ({ id: `${m.name}.${field.name}`, message: i === 0 ? m.name : '', description: i === 0 ? m.description : '', field })));

const COLUMNS: Array<TableColumn<FieldRow>> = [
  {
    key: 'message',
    label: 'Message',
    wrap: 'words',
    render: (r) =>
      r.message === '' ? null : (
        <VerticalStack gap="gap-0">
          <Text mono weight="bold" text={r.message} />
          <ToolSays text={r.description} />
        </VerticalStack>
      ),
  },
  { key: 'name', label: 'Field', nowrap: true, render: (r) => <Text mono text={r.field.name} /> },
  { key: 'type', label: 'Type and limit', wrap: 'words', render: (r) => <Text size="sm" text={typeText(r.field.type)} /> },
  { key: 'required', label: 'Required', nowrap: true, render: (r) => <Text size="sm" tone={r.field.required ? 'default' : 'muted'} text={r.field.required ? 'yes' : 'no'} /> },
  {
    key: 'risk',
    label: 'Risk',
    nowrap: true,
    render: (r) => {
      const risk = fieldRisk(r.field.type);
      return risk ? <RiskBadge risk={risk} /> : null;
    },
  },
];

export function TableView({ actors }: { actors: Actor[] }) {
  return (
    <VerticalStack gap="gap-5">
      {actors.map((a) => (
        <VerticalStack key={a.name} gap="gap-2">
          <Text block heading={3} weight="bold" size="lg" text={`Actor: ${a.name}`} />
          <Wake actor={a} />
          <DataTable rows={rowsOf(a)} columns={COLUMNS} rowKey="id" ariaLabel={`Fields of ${a.name}`} />
        </VerticalStack>
      ))}
    </VerticalStack>
  );
}

function riskCount(message: ActorMessage): number {
  return message.fields.filter((f) => fieldRisk(f.type)).length;
}

export function MessageCards({ actors }: { actors: Actor[] }) {
  return (
    <Tabs
      ariaLabel="Actor"
      tabs={actors.map((a) => ({
        key: a.name,
        label: `Actor ${a.name}`,
        count: a.messages.reduce((n, m) => n + riskCount(m), 0),
        attention: true,
        children: (
          <VerticalStack gap="gap-3">
            <Wake actor={a} />
            {a.messages.map((m) => (
              <Card key={m.name} padding="sm" border>
                <VerticalStack gap="gap-2">
                  <HorizontalStack gap="gap-2" justify="justify-between" align="items-center">
                    <Text mono weight="bold" size="lg" text={m.name} />
                    {riskCount(m) === 0 ? <Badge label="Nothing risky" variant="success" tone="subtle" /> : <Badge label={`${riskCount(m)} to check`} variant="warning" />}
                  </HorizontalStack>
                  <ToolSays text={m.description} />
                  <VerticalStack gap="gap-0.5" divided>
                    {m.fields.map((f) => <FieldLine key={f.name} field={f} />)}
                  </VerticalStack>
                </VerticalStack>
              </Card>
            ))}
          </VerticalStack>
        ),
      }))}
    />
  );
}

function shortType(field: ActorField): string {
  const t = field.type;
  if (t.kind === 'string') return `text<=${t.max.toLocaleString('en-US')} [${t.charset}]`;
  if (t.kind === 'int') return `int ${t.min}..${t.max.toLocaleString('en-US')}`;
  if (t.kind === 'enum') return t.values.join(' | ');
  return 'bool';
}

export function Signature({ actors }: { actors: Actor[] }) {
  return (
    <VerticalStack gap="gap-5">
      <Text block size="sm" tone="muted" text={'"?" marks an optional field. Comments in italic are declared by the tool and not verified.'} />
      {actors.map((a) => (
        <VerticalStack key={a.name} gap="gap-2">
          <Text block heading={3} mono weight="bold" size="lg" text={`actor ${a.name}`} />
          <VerticalStack padding="sm" tint="danger">
            <Text block mono weight="semibold" wrap="anywhere" text={`$ ${a.wakeCommand}`} />
            <Text block size="sm" tone="danger" text={WAKE_NOTE} />
          </VerticalStack>
          {a.messages.map((m) => (
            <VerticalStack key={m.name} gap="gap-0">
              <Text block size="sm" tone="muted" italic text={`// declared by the tool: "${m.description}"`} />
              <Text block mono weight="bold" text={`${m.name}(`} />
              <VerticalStack gap="gap-0" indent={6}>
                {m.fields.map((f) => {
                  const risk = fieldRisk(f.type);
                  return (
                    <Text key={f.name} block mono size="sm" wrap="anywhere" text="">
                      <Text mono size="sm" text={`${f.name}${f.required ? '' : '?'}: `} />
                      <Text mono size="sm" {...(risk ? { tone: risk.level, weight: 'bold' } : {})} text={shortType(f)} />
                      {risk ? <Text mono size="sm" tone={risk.level} weight="bold" text={`  << ${risk.label.toUpperCase()}`} /> : null}
                    </Text>
                  );
                })}
              </VerticalStack>
              <Text block mono weight="bold" text=")" />
            </VerticalStack>
          ))}
        </VerticalStack>
      ))}
    </VerticalStack>
  );
}

export function Walkthrough({ actors, note }: { actors: Actor[]; note: React.ReactNode }) {
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <VerticalStack gap="gap-2" align="items-start">
        <Text block weight="semibold" text="Sample only: nothing was signed." />
        <ButtonAction label="Start again" variant="neutral" size="sm" onClick={() => setDone(false)} />
      </VerticalStack>
    );
  }
  const step = (question: string, body: React.ReactNode) => (
    <VerticalStack gap="gap-3">
      <Text block heading={3} weight="bold" size="lg" text={question} />
      {body}
    </VerticalStack>
  );
  return (
    <Stepper
      completedLabel="Sign (sample)"
      onComplete={() => setDone(true)}
      steps={[
        { label: 'Code', items: step('Do you accept that these commands run on this machine?', actors.map((a) => <Wake key={a.name} actor={a} />)) },
        { label: 'Free text', items: step('These fields carry almost any text. Do you trust the actor with it?', <RiskList actors={actors} level="danger" />) },
        { label: 'Limits', items: step('Are these limits reasonable?', <RiskList actors={actors} level="warning" />) },
        {
          label: 'Sign',
          items: step('Everything you sign', (
            <>
              <Text block size="sm" tone="muted" text="Message descriptions are declared by the tool and not verified." />
              <AllMessages actors={actors} open />
              {note}
            </>
          )),
        },
      ]}
    />
  );
}
