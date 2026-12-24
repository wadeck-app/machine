import React from 'react';
import { ButtonAction, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { InstallSteps } from './InstallSteps.js';
import { reasonLine } from '../lib/signer/guide.js';
import type { Detection } from '../lib/signer/port.js';
import { LabelledStack } from './forks/LabelledStack.js';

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
    <VerticalStack gap="gap-0" data-testid="signer-absent">
      <VerticalStack gap="gap-2">
        <Notice
          variant="warning"
          label={unknown ? `The signer extension did not answer as expected. ${reasonLine(detection.reason)}` : 'Signing needs the Machine signer extension, which this browser does not report'}
        />
        {!unknown && (
          <LabelledStack as="p" direction="block">
            <Text tone="muted" size="sm" text={reasonLine(detection.reason)} />
          </LabelledStack>
        )}
        <InstallSteps origin={origin} extensionFolder={extensionFolder} />
        <LabelledStack direction="block">
          <ButtonAction label="Check again" variant="secondary" size="sm" disabled={checking} onClick={onCheckAgain} />
        </LabelledStack>
        <LabelledStack as="p" direction="block">
          <Text tone="muted" size="sm" text="Without the extension, use the command line, which needs none: machine admin allow <machine> -- <command> (`machine requests <machine> --full` lists what waits, with the command of each)." />
        </LabelledStack>
      </VerticalStack>
    </VerticalStack>
  );
}
