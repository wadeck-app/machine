import React from 'react';
import { ButtonAction, Notice, Spinner, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { ExtensionPairPanel, type IdentitySource } from './ExtensionPairPanel.js';
import { SignerAbsentNotice } from './SignerAbsentNotice.js';
import { extensionCoverageIn } from '../lib/signer/extensionReady.js';
import { ExtensionOutdatedBanner } from './ExtensionOutdatedBanner.js';
import { useSignerRoute } from './useSignerRoute.js';
import { LabelledStack } from './forks/LabelledStack.js';

// What replaces the passphrase row when the extension signs: only the STATE. The summary and the Sign click are in the extension's popup, the passphrase is typed
// there and nowhere in the page.

export interface ExtensionSignRowProps {
  /** False: this action cannot sign with the extension yet (not built): blocking notice, with the way out. */
  supported: boolean;
  extensionFolder?: string | undefined;
  /** The admin key this machine pinned, proposed to the extension by "Pair the extension". */
  identity?: IdentitySource | undefined;
}

export function ExtensionSignRow({ supported, extensionFolder, identity }: ExtensionSignRowProps) {
  const route = useSignerRoute();
  const { detection, checking } = route;
  if (!supported) {
    return (
      <VerticalStack gap="gap-2">
        <Notice variant="warning" label="Signing only with the extension is on, but this action cannot sign with the extension yet. Nothing can be signed here: use the command line (machine admin ...), or turn the setting off to type the passphrase." />
        <LabelledStack direction="block">
          <ButtonAction label="Turn off signing only with the extension" variant="secondary" size="sm" onClick={() => signerRoute.setEnabled(false)} />
        </LabelledStack>
      </VerticalStack>
    );
  }
  if (detection === null) {
    return (
      <LabelledStack direction="block" testId="signer-checking">
        <Spinner size="sm" label="Checking for the Machine signer extension..." />
      </LabelledStack>
    );
  }
  if (detection.state !== 'present') {
    return <SignerAbsentNotice detection={detection} extensionFolder={extensionFolder ?? route.extensionFolder} checking={checking} onCheckAgain={() => void signerRoute.check()} />;
  }
  if (detection.status?.paired === false) {
    return <ExtensionPairPanel identity={identity} />;
  }
  // An extension older than the page: no Sign, the steps to update it (the full banner of the status line when it is on the page, a compact line otherwise).
  if (extensionCoverageIn(route).kind === 'outdated') {
    return <ExtensionOutdatedBanner yieldToFullBanner />;
  }
  const unlocked = detection.status?.unlocked === true;
  return (
    <LabelledStack as="p" direction="block" testId="signer-present">
      <Text size="sm" text={unlocked ? 'Unlocked in the extension: click Sign in its window.' : 'Locked: the extension asks for the passphrase in its own window.'} />
    </LabelledStack>
  );
}
