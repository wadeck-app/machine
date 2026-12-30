import React from 'react';
import { CodeBlock, Text } from '@wadeck-app/dsl-ui';
import { fieldValues, type ActorMessage } from '../lib/actorSample.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { FieldsTable } from './FieldList.js';
import { StdinBadge } from './StdinBadge.js';

export const messageOf = (row: TableRow): ActorMessage => row.sample as ActorMessage;
const noPayload = <Text mono size="xs" tone="muted" text="No payload" />;

/** The field list of a message, with this request's values unless it is what gets signed (`rulesOnly`). An open stdin shows its payload, or its badge when signed. */
export function ActorFields({ message: { command, decl, payload }, rulesOnly = false }: { message: ActorMessage; rulesOnly?: boolean }) {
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
