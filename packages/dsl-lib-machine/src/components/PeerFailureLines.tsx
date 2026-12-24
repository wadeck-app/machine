import React from 'react';
import { ButtonAction, CodeBlock, HorizontalStack, InfoTip, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { PeerFailureLine } from '../lib/peerFailureLines.js';

// The machines that did not answer, told in place under the strip (MACH-214, T7): one plain line each, the action that fits (Retry), the fix as a copyable command when there is one.
// The technical cause is behind the info button.

export interface PeerFailureLinesProps {
  lines: readonly PeerFailureLine[];
  onRetry: () => void;
  /** A read is running: Retry shows it. */
  retrying?: boolean;
}

export function PeerFailureLines({ lines, onRetry, retrying = false }: PeerFailureLinesProps) {
  if (lines.length === 0) return null;
  return (
    <VerticalStack gap="gap-2" data-testid="peer-failures">
      {lines.map((l) => (
        <VerticalStack key={l.name} gap="gap-1" role="group" ariaLabel={`${l.name} did not answer`}>
          <HorizontalStack wrap align="items-center" gap="gap-2">
            <Text size="sm" text={l.line} />
            <InfoTip label={`Why ${l.name} did not answer`} text={l.cause} />
            {l.retry && <ButtonAction label="Retry" variant="secondary" size="xs" loading={retrying} onClick={onRetry} />}
          </HorizontalStack>
          {l.command !== undefined && (
            <>
              <CodeBlock text={l.command} wrap copyPlacement="end" copyLabel={`Copy the command for ${l.name}`} ariaLabel={`Command that makes ${l.name} send its requests`} />
              {l.commandNote !== undefined && <Text size="xs" tone="muted" text={l.commandNote} />}
            </>
          )}
        </VerticalStack>
      ))}
    </VerticalStack>
  );
}
