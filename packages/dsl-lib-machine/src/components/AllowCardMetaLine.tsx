import React from 'react';
import { HorizontalStack, Text, Tooltip } from '@wadeck-app/dsl-ui';
import { signedHeadline, type ProgressRecord } from '../lib/allowProgress.js';
import { MachineName } from './MachineName.js';

/** Machine and lifetime: one muted 12px line, the full signing sentence in the tooltip of the lifetime. */
export function AllowCardMetaLine({ record }: { record: ProgressRecord }) {
  const signed = record.signedSummary;
  return (
    <HorizontalStack gap="gap-1" align="items-center">
      <Text tone="muted" size="xs" text="on" />
      <MachineName name={record.machineName} muted size="xs" />
      {signed !== undefined && (
        <>
          {/* The sentence is ALWAYS reachable (the Text tooltip shows only when the run is cut): the Tooltip owns it. */}
          <Tooltip content={signed.full} maxWidth="md" shrinkable>
            <Text tone="muted" size="xs" truncate tooltip={false} text={`Signed: ${signedHeadline(signed.short)}`} />
          </Tooltip>
        </>
      )}
    </HorizontalStack>
  );
}
