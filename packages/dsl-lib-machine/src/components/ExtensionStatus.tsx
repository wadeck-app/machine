import React, { useEffect, useState } from 'react';
import { Badge, ButtonAction, HorizontalStack, Switch, Text, VerticalStack, type BadgeVariant } from '@wadeck-app/dsl-ui';
import type { Detection } from '../lib/signer/port.js';
import { reasonLine } from '../lib/signer/guide.js';
import { classifyExtensionVersion, type VersionCheck } from '../lib/signer/extensionVersionCheck.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { pairExtension } from '../lib/signer/pairing.js';
import { readSelfPairProposal } from '../lib/signer/pinnedIdentity.js';
import { shellAllowApi } from '../lib/allowFlow.js';
import { extensionCoverageIn } from '../lib/signer/extensionReady.js';
import { ExtensionOutdatedBanner } from './ExtensionOutdatedBanner.js';
import { InstallStepList } from './InstallStepList.js';
import { useSignerRoute } from './useSignerRoute.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The one permanent place of a page that says where the signer extension stands, on ONE line: a badge, the switch of the route (the
// same `signerRoute` setting the signing dialogs read) and, when it is not there, an Install disclosure holding why and the steps. It asks the extension itself, whatever the route.

// The tooltip says the version in every state (the label stays short): both versions when outdated, "newer" without alarm, why it cannot tell when the module did not say.
function badgeOf(detection: Detection | null, check: VersionCheck | null, versionProblem: string | undefined): { label: string; variant: BadgeVariant; title?: string } {
  if (detection === null) return { label: 'Checking', variant: 'default' };
  if (detection.state !== 'present') return { label: detection.state === 'unknown' ? 'Not answering' : 'Not installed', variant: 'warning' };
  if (check?.kind === 'outdated') return { label: 'Outdated', variant: 'warning', title: reasonLine(check.detail) };
  const title = check === null ? undefined : check.kind === 'ok' ? `Extension ${check.actual}` : check.kind === 'newer' ? reasonLine(check.detail) : reasonLine(`${check.detail}${versionProblem !== undefined ? ` (${versionProblem})` : ''}`);
  const base = detection.status?.paired === false ? { label: 'Installed, not paired', variant: 'info' as const } : { label: 'Paired', variant: 'success' as const };
  return title === undefined ? base : { ...base, title };
}

// No props: the interface exists so that the registry generator does not take the component for a container of children.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ExtensionStatusProps {}

/**
 * Where the signer extension stands, in the page, on one line: a badge (Not installed, Installed not paired, Paired, Outdated when its version differs from the one
 * the machine module expects: then an Update disclosure with the rebuild command), the switch "Sign with the
 * extension" and, when it is not installed, an Install disclosure with the reason and the steps. Put it once, after the AdminKeyChip, on a page that signs.
 *
 * @registryCategory atomic
 * @registryTags signer extension install status pair
 */
export function ExtensionStatus(_props: ExtensionStatusProps) {
  const route = useSignerRoute();
  const { detection, enabled, checking, extensionFolder, expectedVersion, versionProblem } = route;
  // The Install fold is closed by default; the Update one (the fix of an outdated extension) is open until the human hides it.
  const [toggled, setToggled] = useState<boolean | null>(null);
  useEffect(() => {
    if (detection === null && !checking) void signerRoute.check();
  }, [detection, checking]);
  // The module says which extension version this page expects, once the extension answered (Check again asks again).
  const answered = detection?.state === 'present';
  useEffect(() => {
    if (answered) void signerRoute.loadInstall();
  }, [answered]);
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  // Same pairing as the signing dialogs: the pinned key and its encrypted file are proposed, the human types the passphrase in the extension window only.
  const pair = () => {
    setPairing(true);
    setPairError(null);
    readSelfPairProposal(shellAllowApi())
      .then((who) => pairExtension(signerRoute.port(), who))
      .then(() => signerRoute.check())
      .catch((e: unknown) => setPairError((e as Error).message))
      .finally(() => setPairing(false));
  };
  const present = detection?.state === 'present';
  const versionCheck = present ? classifyExtensionVersion(detection.status?.extVersion, expectedVersion, detection.status?.protocols) : null;
  // Older than the page by version, or by what it signs (the list of documents its status reports): the same state, the same fix.
  const coverage = extensionCoverageIn(route);
  const check: VersionCheck | null = versionCheck?.kind !== 'outdated' && coverage.kind === 'outdated' ? { kind: 'outdated', actual: coverage.actual, expected: coverage.needed, detail: coverage.detail } : versionCheck;
  const outdated = check?.kind === 'outdated';
  const open = toggled ?? outdated;
  const badge = badgeOf(detection, check, versionProblem);
  const unpaired = detection?.status?.paired === false;
  const again = () => {
    void signerRoute.refreshInstall();
    void signerRoute.check();
  };
  return (
    <VerticalStack gap="gap-1" data-testid="extension-status">
      <HorizontalStack gap="gap-2" align="items-center" wrap>
        <Text size="sm" text="Signer extension" />
        <Badge label={badge.label} variant={badge.variant} tone="subtle" focusable {...(badge.title !== undefined ? { title: badge.title } : unpaired ? { title: 'Press Pair, then confirm in the extension window.' } : {})} />
        {unpaired && outdated && <Text tone="warning" size="sm" text="Outdated extension: update it first, then pair." />}
        {unpaired && <ButtonAction label="Pair" variant="primary" size="sm" disabled={pairing} onClick={pair} />}
        <Switch label="Sign with the extension" size="sm" checked={enabled} onChange={(on) => signerRoute.setEnabled(on)} />
        {(!present || outdated) && <ButtonAction label={present ? 'Update' : 'Install'} variant="link" size="sm" ariaExpanded={open} onClick={() => setToggled(!open)} />}
      </HorizontalStack>
      {unpaired && !pairing && pairError === null && <Text tone="muted" size="sm" text={'Press Pair, then confirm in the extension window. Once paired, this line reads "Signer extension: Paired".'} />}
      {pairing && <Text tone="muted" size="sm" text="Confirm in the extension window..." />}
      {pairError !== null && <Text tone="danger" size="sm" text={pairError} />}
      {/* The full banner (open) says the fact once; folded, one pointer line stands in for it. */}
      {outdated && !open && (
        <VerticalStack gap="gap-0" data-testid="extension-outdated-warning">
          <Text tone="warning" size="sm" text="Signer extension out of date: signing is off. Press Update for the steps." />
        </VerticalStack>
      )}
      {(!present || outdated) && open && (
        <VerticalStack gap="gap-1">
          {detection !== null && !outdated && (
            <LabelledStack as="p" direction="block">
              <Text tone="muted" size="sm" text={reasonLine(detection.reason)} />
            </LabelledStack>
          )}
          {outdated ? (
            <ExtensionOutdatedBanner versionDetail={check.detail} />
          ) : (
            <>
              <InstallStepList origin={window.location.origin} extensionFolder={extensionFolder} mode="install" />
              <HorizontalStack gap="gap-2">
                <ButtonAction label="Check again" variant="secondary" size="sm" disabled={checking} onClick={again} />
              </HorizontalStack>
            </>
          )}
        </VerticalStack>
      )}
    </VerticalStack>
  );
}
