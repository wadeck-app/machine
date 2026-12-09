import React, { useEffect } from 'react';
import { ButtonAction, HeaderActions, HorizontalStack, Text, Tooltip } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { useSignerRoute } from './useSignerRoute.js';

// The key chip when the extension signs. `status` carries no expiry (spec section 17, review M4): the chip says "Unlocked in the extension" with NO countdown, and its
// tooltip says the extension holds the time. Lock now is a `lock` message to the extension. Nothing while the key is locked or the extension is not there (the
// dialogs say that where it matters).

export const EXTENSION_CHIP_TIP = 'The extension holds the key and its unlock time: the countdown and the choice of how long are in the extension window';

export function ExtensionKeyChip() {
  const { detection, enabled } = useSignerRoute();
  useEffect(() => {
    if (enabled && detection === null) void signerRoute.check();
  }, [enabled, detection]);
  if (!enabled || detection?.state !== 'present' || detection.status?.unlocked !== true) {
    return null;
  }
  return (
    <HeaderActions>
      <LabelledStack direction="block" testId="extension-key-chip" pushEnd noShrink>
        <HorizontalStack gap="gap-2" align="items-center">
          <Tooltip content={EXTENSION_CHIP_TIP} maxWidth="md" side="bottom" align="end">
            <TextRun focusable>
              <Text size="sm" text="Unlocked in the extension" />
            </TextRun>
          </Tooltip>
          <ButtonAction
            label="Lock now"
            variant="secondary"
            size="sm"
            onClick={() => {
              void signerRoute
                .port()
                .send({ v: 1, type: 'lock' })
                .then(() => signerRoute.check());
            }}
          />
        </HorizontalStack>
      </LabelledStack>
    </HeaderActions>
  );
}
