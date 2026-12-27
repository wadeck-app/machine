import React, { useEffect, useState } from 'react';
import { Text } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';

/** How long the page waits for the extension window before it says what to do. */
export const EXTENSION_WAIT_HINT_MS = 8000;

/** One short line under the "Waiting for the extension window..." spinner, shown once the wait is long. Mounted only while waiting: unmounting resets the delay. */
export function ExtensionWaitHint({ delayMs = EXTENSION_WAIT_HINT_MS }: { delayMs?: number }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);
  if (!late) {
    return null;
  }
  return (
    <LabelledStack as="p" direction="block" testId="extension-wait-hint">
      <Text tone="muted" size="sm" text="No window? Open the Machine signer from the Chrome toolbar. If none opens, the extension build is older than this page: rebuild it with Update the extension (Signer extension line), then reload it at chrome://extensions." />
    </LabelledStack>
  );
}
