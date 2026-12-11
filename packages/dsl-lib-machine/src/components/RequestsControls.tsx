import React from 'react';
import { ButtonAction, HorizontalStack, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { AllowStyleSwitch } from './AllowStyleSwitch.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
import { SaferModeSwitch } from './SaferModeSwitch.js';
import type { RequestsLayout } from './useRequestsLayout.js';
import type { RemoteLoaded, RemoteRequests } from './useRemoteRequests.js';
import type { useAllowStyle } from './useAllowStyle.js';
import type { useSaferMode } from './useSaferMode.js';

export const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 8);

export interface RequestsControlsProps {
  layout: RequestsLayout;
  /** The machine filter (variant B draws it in the row of the filters of its table). */
  machineFilter: React.ReactNode;
  remoteAvailable: boolean;
  peerCount: number;
  remoteState: RemoteRequests;
  loaded: RemoteLoaded | null;
  /** Some machine failed to answer the peek (not a recipient, too old): signing the list with the admin key is the way to read it. */
  hasFailures: boolean;
  allowAvailable: boolean;
  saferMode: ReturnType<typeof useSaferMode>;
  allowStyle: ReturnType<typeof useAllowStyle>;
  /** The one muted line about the other machines (only while they are read or slow). */
  remoteLine: string | null;
  onUnlock: () => void;
}

/** The row of controls above the lists: the machine filter, Refresh, Unlock, the safer mode and the style of the cards, and under it the one line about the other machines. */
export function RequestsControls({ layout, machineFilter, remoteAvailable, peerCount, remoteState, loaded, hasFailures, allowAvailable, saferMode, allowStyle, remoteLine, onUnlock }: RequestsControlsProps) {
  const reads = remoteAvailable && peerCount > 0;
  return (
    // The line under the row of controls sits closer to it than the blocks of the page do.
    <VerticalStack gap="gap-2">
      <HorizontalStack wrap align="items-end" gap="gap-3">
        {/* Variant B draws the machine filter in the row of the filters of its table. */}
        {layout === 'A' && machineFilter}
        {/* The time of the last read is here, not in a line of its own. A span: the button does not take the aria-describedby of the tooltip. */}
        {reads && (
          <Tooltip content={loaded === null ? 'Not read yet' : `Updated ${clock(loaded.at)}`}>
            <TextRun>
              <ButtonAction label="Refresh" variant="secondary" disabled={remoteState.pulling} onClick={remoteState.refresh} />
            </TextRun>
          </Tooltip>
        )}
        {/* Locked and a machine refused the peek (not a recipient, too old): signing the list with the admin key is the way to read it. */}
        {reads && !remoteState.unlocked && hasFailures && <ButtonAction label="Unlock" variant="secondary" onClick={onUnlock} />}
        {allowAvailable && (
          <LabelledStack direction="row" wrap align="end" gapX="6" gapY="2" pushEnd>
            <SaferModeSwitch value={saferMode.on} onChange={saferMode.choose} problem={saferMode.problem} />
            {layout === 'A' && <AllowStyleSwitch value={allowStyle.style} onChange={allowStyle.choose} problem={allowStyle.problem} />}
          </LabelledStack>
        )}
      </HorizontalStack>
      {reads && remoteLine !== null && <Text size="sm" tone="muted" text={remoteLine} live />}
    </VerticalStack>
  );
}
