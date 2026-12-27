import React from 'react';
import { ButtonAction, CodeBlock, HorizontalStack, InfoTip, Spinner, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { PeerFailureLine } from '../lib/peerFailureLines.js';

// The machines that did not answer, told in place under the strip (MACH-214, T7): one plain line each, the action that fits (Retry, Wake), the fix as a copyable command when there is one.
// The technical cause is behind the info button. Wake (MACH-250) sends the wake signal of THAT machine, only when the person presses it.

export interface PeerFailureLinesProps {
  lines: readonly PeerFailureLine[];
  /** Reads that machine again (its uuid; undefined for a line that has none: the page then reads every machine). */
  onRetry: (uuid: string | undefined) => void;
  /** Sends the wake signal of the machine (its uuid). Absent: no Wake button. */
  onWake?: (uuid: string) => void;
  /** The uuids being woken now: their Wake button cannot be pressed again, nor their Retry. */
  waking?: readonly string[];
  /** What the last wake of a machine (uuid) said, in plain words. */
  wakeResults?: Readonly<Record<string, string>>;
  /** The uuids whose Retry is running: only their Retry button shows it (MACH-259). */
  retrying?: readonly string[];
}

export function PeerFailureLines({ lines, onRetry, onWake, waking = [], wakeResults = {}, retrying = [] }: PeerFailureLinesProps) {
  if (lines.length === 0) {
    return null;
  }
  return (
    <VerticalStack gap="gap-2" data-testid="peer-failures">
      {lines.map((l) => (
        <VerticalStack key={l.name} gap="gap-1" role="group" ariaLabel={`${l.name} did not answer`}>
          <HorizontalStack wrap align="items-center" gap="gap-2">
            <Text size="sm" text={l.line} />
            <InfoTip label={`Why ${l.name} did not answer`} text={l.cause} />
            {l.retry && <ButtonAction label="Retry" variant="secondary" size="xs" loading={l.uuid !== undefined && retrying.includes(l.uuid)} disabled={l.uuid !== undefined && waking.includes(l.uuid)} onClick={() => onRetry(l.uuid)} />}
            {l.wake === true && l.uuid !== undefined && onWake !== undefined && <ButtonAction label="Wake" ariaLabel="Wake" variant="secondary" size="xs" disabled={waking.includes(l.uuid)} loading={waking.includes(l.uuid)} onClick={() => onWake(l.uuid as string)} />}
          </HorizontalStack>
          {l.uuid !== undefined && waking.includes(l.uuid) && <Spinner size="sm" label={wakeResults[l.uuid] ?? `Waking ${l.name}... (usually a few seconds)`} />}
          {l.uuid !== undefined && !waking.includes(l.uuid) && wakeResults[l.uuid] !== undefined && <Text size="xs" tone="muted" text={wakeResults[l.uuid] as string} />}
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
