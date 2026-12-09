import React from 'react';
import { ButtonAction, Collapsible, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { installSteps } from '../lib/signer/guide.js';
import type { Detection } from '../lib/signer/port.js';

// Where the passphrase field is today, when signing needs the Machine signer extension and the browser does not report it (spec browser-signer-extension.md
// sections 6 and 11). Blocking: no passphrase field, no fallback. ONE install action that unfolds the steps of `installSteps` (build for THIS page address, load
// unpacked, check the id); no store link (the extension is not published, decision 173). "Check again" asks the extension again without reloading the page.

export interface SignerAbsentNoticeProps {
  detection: Detection;
  /** The folder to choose in "Load unpacked" when the owner gives one; undefined: the folder the build writes. */
  extensionFolder?: string | undefined;
  /** The address of this page, the origin the extension is built for. Default: the address of the window. */
  origin?: string;
  checking?: boolean;
  onCheckAgain: () => void;
}

export function SignerAbsentNotice({ detection, extensionFolder, origin = window.location.origin, checking = false, onCheckAgain }: SignerAbsentNoticeProps) {
  const unknown = detection.state === 'unknown';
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
            {installSteps(origin, extensionFolder).map((step) => (
              <p key={step}>
                <Text size="sm" text={step} />
              </p>
            ))}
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
