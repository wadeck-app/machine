import React, { useEffect, useState } from 'react';
import { Badge, ButtonAction, HorizontalStack, Switch, Text, VerticalStack, type BadgeVariant } from '@wadeck-app/dsl-ui';
import type { Detection } from '../lib/signer/port.js';
import { reasonLine } from '../lib/signer/guide.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { pairExtension } from '../lib/signer/pairing.js';
import { readSelfAdminIdentity } from '../lib/signer/pinnedIdentity.js';
import { shellAllowApi } from '../lib/allowFlow.js';
import { InstallStepList } from './InstallStepList.js';
import { useSignerRoute } from './useSignerRoute.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The one permanent place of a page that says where the signer extension stands, on ONE line: a badge, the switch of the route (the
// same `signerRoute` setting the signing dialogs read) and, when it is not there, an Install disclosure holding why and the steps. It asks the extension itself, whatever the route.

function badgeOf(detection: Detection | null): { label: string; variant: BadgeVariant } {
  if (detection === null) return { label: 'Checking', variant: 'default' };
  if (detection.state !== 'present') return { label: detection.state === 'unknown' ? 'Not answering' : 'Not installed', variant: 'warning' };
  return detection.status?.paired === false ? { label: 'Installed, not paired', variant: 'info' } : { label: 'Paired', variant: 'success' };
}

// No props: the interface exists so that the registry generator does not take the component for a container of children.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ExtensionStatusProps {}

/**
 * Where the signer extension stands, in the page, on one line: a badge (Not installed, Installed not paired, Paired), the switch "Sign with the
 * extension" and, when it is not installed, an Install disclosure with the reason and the steps. Put it once, after the AdminKeyChip, on a page that signs.
 *
 * @registryCategory atomic
 * @registryTags signer extension install status pair
 */
export function ExtensionStatus(_props: ExtensionStatusProps) {
  const { detection, enabled, checking, extensionFolder } = useSignerRoute();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (detection === null && !checking) void signerRoute.check();
  }, [detection, checking]);
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  // Same pairing as the signing dialogs: the pinned key is proposed, the human confirms (key id, key file, passphrase) in the extension window only.
  const pair = () => {
    setPairing(true);
    setPairError(null);
    readSelfAdminIdentity(shellAllowApi())
      .then((who) => pairExtension(signerRoute.port(), who))
      .then(() => signerRoute.check())
      .catch((e: unknown) => setPairError((e as Error).message))
      .finally(() => setPairing(false));
  };
  const badge = badgeOf(detection);
  const present = detection?.state === 'present';
  const unpaired = detection?.status?.paired === false;
  return (
    <VerticalStack gap="gap-1" data-testid="extension-status">
      <HorizontalStack gap="gap-2" align="items-center" wrap>
        <Text size="sm" text="Signer extension" />
        <Badge label={badge.label} variant={badge.variant} tone="subtle" {...(unpaired ? { title: 'Press Pair, then confirm in the extension window.' } : {})} />
        {unpaired && <ButtonAction label="Pair" variant="primary" size="sm" disabled={pairing} onClick={pair} />}
        <Switch label="Sign with the extension" size="sm" checked={enabled} onChange={(on) => signerRoute.setEnabled(on)} />
        {!present && <ButtonAction label="Install" variant="link" size="sm" ariaExpanded={open} onClick={() => setOpen((o) => !o)} />}
      </HorizontalStack>
      {pairing && <Text tone="muted" size="sm" text="Confirm in the extension window..." />}
      {pairError !== null && <Text tone="danger" size="sm" text={pairError} />}
      {!present && open && (
        <VerticalStack gap="gap-1">
          {detection !== null && (
            <LabelledStack as="p" direction="block">
              <Text tone="muted" size="sm" text={reasonLine(detection.reason)} />
            </LabelledStack>
          )}
          <InstallStepList origin={window.location.origin} extensionFolder={extensionFolder} />
          <HorizontalStack gap="gap-2">
            <ButtonAction label="Check again" variant="secondary" size="sm" disabled={checking} onClick={() => void signerRoute.check()} />
          </HorizontalStack>
        </VerticalStack>
      )}
    </VerticalStack>
  );
}
