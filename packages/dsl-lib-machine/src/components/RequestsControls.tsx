import React from 'react';
import { ButtonAction, HorizontalStack, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { skippedLine } from '../lib/remoteWaitLine.js';
import { SaferModeSwitch } from './SaferModeSwitch.js';
import type { RemoteLoaded, RemoteRequests } from './useRemoteRequests.js';
import type { useSaferMode } from './useSaferMode.js';

export const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 8);

export interface RequestsControlsProps {
  remoteAvailable: boolean;
  peerCount: number;
  remoteState: RemoteRequests;
  loaded: RemoteLoaded | null;
  /** Some machine failed to answer the peek (not a recipient, too old): signing the list with the admin key is the way to read it. */
  hasFailures: boolean;
  allowAvailable: boolean;
  saferMode: ReturnType<typeof useSaferMode>;
  onUnlock: () => void;
}

/** The row of controls above the lists: Refresh, Unlock and the safer mode, and under it the lines about the machines not asked and the PIN. */
export function RequestsControls({ remoteAvailable, peerCount, remoteState, loaded, hasFailures, allowAvailable, saferMode, onUnlock }: RequestsControlsProps) {
  const reads = remoteAvailable && peerCount > 0;
  const skipped = skippedLine(remoteState.skipped);
  const unlockShown = reads && !remoteState.unlocked && hasFailures;
  return (
    // The line under the row of controls sits closer to it than the blocks of the page do.
    <VerticalStack gap="gap-2">
      {/* Two children whose positions never change (a switch that moves in the list is mounted again and loses a click in flight): the buttons, then the safer mode at the end of the row. */}
      <HorizontalStack wrap align="items-end" gap="gap-3" itemSizes={[undefined, 'end']}>
        <HorizontalStack wrap align="items-end" gap="gap-3">
          {/* The time of the last read is here, not in a line of its own. */}
          {reads && (
            <Tooltip content={loaded === null ? 'Not read yet' : `Updated ${clock(loaded.at)}`}>
              <ButtonAction label="Refresh" variant="secondary" loading={remoteState.pulling} onClick={remoteState.refresh} />
            </Tooltip>
          )}
          {/* Locked and a machine refused the peek (not a recipient, too old): signing the list with the admin key is the way to read it. */}
          {unlockShown && <ButtonAction label="Unlock" variant="secondary" onClick={onUnlock} />}
        </HorizontalStack>
        {allowAvailable && (
          <HorizontalStack wrap align="items-end" gapX="gap-6" gapY="gap-2">
            <SaferModeSwitch value={saferMode.on} onChange={saferMode.choose} problem={saferMode.problem} />
          </HorizontalStack>
        )}
      </HorizontalStack>
      {reads && remoteState.pinNeeded && (
        <HorizontalStack align="items-center" gap="gap-2">
          <Text size="sm" tone="muted" text="PIN needed: the page does not read the other machines until the app-core PIN is entered." live />
          <ButtonAction label="Enter PIN" variant="secondary" onClick={remoteState.enterPin} />
        </HorizontalStack>
      )}
      {reads && skipped !== null && <Text size="sm" tone="muted" text={skipped} live />}
    </VerticalStack>
  );
}
