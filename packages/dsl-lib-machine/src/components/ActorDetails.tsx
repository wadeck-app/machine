import React from 'react';
import { KeyValueList, VerticalStack } from '@wadeck-app/dsl-ui';
import type { TableRow } from '../lib/requestsTableRows.js';
import { ActorFields, messageOf } from './ActorFields.js';
import { LabelledStack } from './forks/LabelledStack.js';

/** The open row of a sample. */
export function ActorDetails({ row }: { row: TableRow }) {
  return (
    <LabelledStack direction="block" contained>
      <VerticalStack gap="gap-2">
        <KeyValueList ariaLabel={`Details of ${row.command}`} items={[{ label: 'Shell', value: row.shell, mono: true }]} />
        <ActorFields message={messageOf(row)} />
      </VerticalStack>
    </LabelledStack>
  );
}
