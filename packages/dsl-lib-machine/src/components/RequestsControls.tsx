import React from 'react';
import { ButtonAction, HorizontalStack, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { skippedLine } from '../lib/remoteWaitLine.js';
import { LabelledStack } from './forks/LabelledStack.js';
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
  /** The one muted line about the other machines (only while they are read or slow). */
  remoteLine: string | null;
  onUnlock: () => void;
}

/** The row of controls above the lists: Refresh, Unlock and the safer mode, and under it the one line about the other machines. */
export function RequestsControls({ remoteAvailable, peerCount, remoteState, loaded, hasFailures, allowAvailable, saferMode, remoteLine, onUnlock }: RequestsControlsProps) {
  const reads = remoteAvailable && peerCount > 0;
  const skipped = skippedLine(remoteState.skipped);
  return (
    // The line under the row of controls sits closer to it than the blocks of the page do.
    <VerticalStack gap="gap-2">
      <HorizontalStack wrap align="items-end" gap="gap-3">
        {/* The time of the last read is here, not in a line of its own. */}
        {reads && (
          <Tooltip content={loaded === null ? 'Not read yet' : `Updated ${clock(loaded.at)}`}>
            <ButtonAction label={remoteState.pulling ? 'Refreshing...' : 'Refresh'} variant="secondary" loading={remoteState.pulling} onClick={remoteState.refresh} />
          </Tooltip>
        )}
        {/* Locked and a machine refused the peek (not a recipient, too old): signing the list with the admin key is the way to read it. */}
        {reads && !remoteState.unlocked && hasFailures && <ButtonAction label="Unlock" variant="secondary" onClick={onUnlock} />}
        {allowAvailable && (
          <LabelledStack direction="row" wrap align="end" gapX="6" gapY="2" pushEnd>
            <SaferModeSwitch value={saferMode.on} onChange={saferMode.choose} problem={saferMode.problem} />
          </LabelledStack>
        )}
      </HorizontalStack>
      {reads && remoteLine !== null && <Text size="sm" tone="muted" text={remoteLine} live />}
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
