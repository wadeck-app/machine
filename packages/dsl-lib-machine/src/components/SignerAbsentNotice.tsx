import React from 'react';
import { ButtonAction, Collapsible, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { Detection } from '../lib/signer/port.js';

// Where the passphrase field is today, when signing needs the Machine signer extension and the browser does not report it (spec browser-signer-extension.md
// sections 6 and 11). Blocking: no passphrase field, no fallback. ONE install action that unfolds the three unpacked-install steps; no store link (the extension is
// not published, decision 173). "Check again" asks the extension again without reloading the page.

export interface SignerAbsentNoticeProps {
  detection: Detection;
  /** The folder to choose in "Load unpacked". NOT BUILT on the backend side yet: undefined says where to find it instead. */
  extensionFolder?: string | undefined;
  checking?: boolean;
  onCheckAgain: () => void;
}

export function SignerAbsentNotice({ detection, extensionFolder, checking = false, onCheckAgain }: SignerAbsentNoticeProps) {
  const unknown = detection.state === 'unknown';
  const folder = extensionFolder !== undefined && extensionFolder !== '' ? extensionFolder : 'the folder printed by `machine status`';
  return (
    <div data-testid="signer-absent">
      <VerticalStack gap="gap-2">
        <Notice
          variant="warning"
          label={unknown ? `The Machine signer extension did not answer as expected: ${detection.reason}. Nothing can be signed from this page until it does.` : 'Signing needs the Machine signer extension, which this browser does not report'}
        />
        {!unknown && (
          <p>
            <Text tone="muted" size="sm" text={`Why: ${detection.reason}.`} />
          </p>
        )}
        <Collapsible title="Install the extension">
          <VerticalStack gap="gap-1">
            <p>
              <Text size="sm" text="1. Open chrome://extensions in Chrome." />
            </p>
            <p>
              <Text size="sm" text="2. Turn on Developer mode (top right)." />
            </p>
            <p>
              <Text size="sm" text={`3. Press Load unpacked and choose the folder ${folder}.`} />
            </p>
          </VerticalStack>
        </Collapsible>
        <div>
          <ButtonAction label="Check again" variant="secondary" size="sm" disabled={checking} onClick={onCheckAgain} />
        </div>
        <p>
          <Text tone="muted" size="sm" text="Without the extension, use the command line, which needs none: machine admin allow <machine> -- <command>." />
        </p>
      </VerticalStack>
    </div>
  );
}
