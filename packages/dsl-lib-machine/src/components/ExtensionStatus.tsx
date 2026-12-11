import React, { useEffect } from 'react';
import { Badge, HorizontalStack, Switch, Text, VerticalStack, type BadgeVariant } from '@wadeck-app/dsl-ui';
import type { Detection } from '../lib/signer/port.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { InstallSteps } from './InstallSteps.js';
import { useSignerRoute } from './useSignerRoute.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The one permanent place of a page that says where the signer extension stands: a badge, why in one line when it is not there, the switch of the route (the
// same `signerRoute` setting the signing dialogs read) and the install steps behind a fold. It asks the extension itself, whatever the route.

function badgeOf(detection: Detection | null): { label: string; variant: BadgeVariant } {
  if (detection === null) return { label: 'Checking', variant: 'default' };
  if (detection.state !== 'present') return { label: detection.state === 'unknown' ? 'Not answering' : 'Not installed', variant: 'warning' };
  return detection.status?.paired === false ? { label: 'Installed, not paired', variant: 'info' } : { label: 'Paired', variant: 'success' };
}

// No props: the interface exists so that the registry generator does not take the component for a container of children.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ExtensionStatusProps {}

/**
 * Where the signer extension stands, in the page: a badge (Not installed, Installed not paired, Paired), why in one line, the switch "Sign with the
 * extension" and the install steps behind "Install the extension". Put it once, after the AdminKeyChip, on a page that signs.
 *
 * @registryCategory atomic
 * @registryTags signer extension install status pair
 */
export function ExtensionStatus(_props: ExtensionStatusProps) {
  const { detection, enabled, checking, extensionFolder } = useSignerRoute();
  useEffect(() => {
    if (detection === null && !checking) void signerRoute.check();
  }, [detection, checking]);
  const badge = badgeOf(detection);
  const present = detection?.state === 'present';
  return (
    <VerticalStack gap="gap-1" data-testid="extension-status">
      <HorizontalStack gap="gap-2" align="items-center">
        <Text size="sm" text="Signer extension" />
        <Badge label={badge.label} variant={badge.variant} tone="subtle" />
        <Switch label="Sign with the extension" size="sm" checked={enabled} onChange={(on) => signerRoute.setEnabled(on)} />
      </HorizontalStack>
      {detection !== null && !present && (
        <LabelledStack as="p" direction="block">
          <Text tone="muted" size="sm" text={`${detection.reason.charAt(0).toUpperCase()}${detection.reason.slice(1)}.`} />
        </LabelledStack>
      )}
      {detection?.status?.paired === false && (
        <LabelledStack as="p" direction="block">
          <Text tone="muted" size="sm" text="Pair it from the Sign dialog of a request (Pair the extension)." />
        </LabelledStack>
      )}
      {!present && <InstallSteps origin={window.location.origin} extensionFolder={extensionFolder} />}
    </VerticalStack>
  );
}
