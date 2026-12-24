import React, { useEffect } from 'react';
import { ButtonAction, CodeBlock, Collapsible, HorizontalStack, Notice, Spinner, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { extensionCoverageIn } from '../lib/signer/extensionReady.js';
import type { Coverage } from '../lib/signer/extensionCoverage.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { registerFullBanner, useFullBannerShown } from '../lib/signer/bannerPresence.js';
import { EXTENSIONS_ADDRESS } from '../lib/signer/guide.js';
import { useSignerRoute } from './useSignerRoute.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The ONE banner of an extension older than the page (whatever the flow: Allow, batch, sets, edit, approve, the status line). It draws nothing when the extension is current,
// so a place only has to mount it. No terminal for the person: the machine module rebuilds the extension folder behind "Update the extension"; what is left is what only
// Chrome allows (open chrome://extensions, click Reload), with the folder and the address copyable.

export interface ExtensionOutdatedBannerProps {
  /** An older build by version only (the status line judges it so): shown even when this build signs every document the page knows. */
  versionDetail?: string | undefined;
  /** The raw text of the failure that led here (what the extension answered), folded under "Show more". */
  technical?: string | undefined;
  /** A place under another one (the Allow dialog): when a full banner is already on the page, draw only a compact line with the Update action. */
  yieldToFullBanner?: boolean | undefined;
}

export function ExtensionOutdatedBanner({ technical, versionDetail, yieldToFullBanner = false }: ExtensionOutdatedBannerProps) {
  const route = useSignerRoute();
  const found = extensionCoverageIn(route);
  const hidden = found.kind === 'ok' && versionDetail === undefined;
  const otherShown = useFullBannerShown();
  const compact = yieldToFullBanner && otherShown;
  const full = !hidden && !compact;
  // Only a banner that yields never counts itself (it would see its own count and flip to compact).
  useEffect(() => (full && !yieldToFullBanner ? registerFullBanner() : undefined), [full, yieldToFullBanner]);
  if (hidden) return null;
  const coverage: Extract<Coverage, { kind: 'outdated' }> = found.kind === 'outdated' ? found : { kind: 'outdated', actual: route.detection?.status?.extVersion, needed: route.expectedVersion, missing: [], detail: '' };
  const { extensionFolder, canRefresh, refreshProblem, refreshing, refreshedTo, refreshError, checking } = route;
  const build = coverage.actual ?? 'not reported';
  const needed = coverage.needed ?? route.expectedVersion;
  // The folder holds the needed build already (just refreshed, or refreshed before this page was opened): only the Reload is left.
  const folderBuild = refreshedTo ?? (route.installedVersion !== undefined && route.installedVersion === needed ? route.installedVersion : undefined);
  const again = () => {
    void signerRoute.refreshInstall();
    void signerRoute.check();
  };
  const title = `Your signer extension is out of date (build ${build}, needed ${needed ?? 'a newer one'}).`;
  const refreshState = (
    <>
      {refreshing && <Spinner size="sm" label="Updating the extension folder..." />}
      {refreshError !== undefined && <Notice variant="danger" label={refreshError} />}
      {folderBuild !== undefined && refreshError === undefined && (
        <LabelledStack as="p" direction="block">
          <Text size="sm" tone="success" text={`The extension folder now holds build ${folderBuild}. Now reload it (steps 2 and 3).`} />
        </LabelledStack>
      )}
    </>
  );
  if (compact) {
    return (
      <VerticalStack gap="gap-2" data-testid="extension-outdated-compact">
        <Notice variant="warning" label={`${title} Signing is off. The steps are in the banner of this page.`} />
        {!canRefresh && <Notice variant="danger" label={`Update from this page is not possible: ${refreshProblem ?? 'the machine module did not say why'}`} />}
        <HorizontalStack gap="gap-2" wrap>
          {canRefresh && <ButtonAction label="Update the extension" variant="primary" size="sm" disabled={refreshing} loading={refreshing} onClick={() => void signerRoute.refreshExtension()} />}
          <ButtonAction label="Check again" variant="secondary" size="sm" disabled={checking} onClick={again} />
        </HorizontalStack>
        {refreshState}
      </VerticalStack>
    );
  }
  return (
    <VerticalStack gap="gap-2" data-testid="extension-outdated">
      <Notice variant="warning" label={title} />
      <LabelledStack as="p" direction="block">
        <Text size="sm" text={`${coverage.detail === '' ? '' : `${coverage.detail} `}Signing is off until it is updated.`} />
      </LabelledStack>
      <LabelledStack as="p" direction="block">
        <Text size="sm" text="1. Update the extension folder from this page:" />
      </LabelledStack>
      {canRefresh ? (
        <LabelledStack direction="block">
          <ButtonAction label="Update the extension" variant="primary" size="sm" disabled={refreshing} loading={refreshing} onClick={() => void signerRoute.refreshExtension()} />
        </LabelledStack>
      ) : (
        <Notice variant="danger" label={`Update from this page is not possible: ${refreshProblem ?? 'the machine module did not say why'}`} />
      )}
      {refreshState}
      <LabelledStack as="p" direction="block">
        <Text size="sm" text={`2. Open ${EXTENSIONS_ADDRESS} in a new tab (browsers do not let a web page open it: copy it and paste it in the address bar):`} />
      </LabelledStack>
      <CodeBlock wrap copyPlacement="end" ariaLabel="Copy chrome://extensions" text={EXTENSIONS_ADDRESS} />
      <LabelledStack as="p" direction="block">
        <Text size="sm" text="3. Click Reload on the Machine signer card (the circular arrow). Its folder must be:" />
      </LabelledStack>
      {extensionFolder !== undefined ? <CodeBlock wrap copyPlacement="end" ariaLabel="Copy the extension folder" text={extensionFolder} /> : <Notice variant="danger" label="The extension folder is not known yet: press Check again; if it stays unknown, update the machine module." />}
      <LabelledStack as="p" direction="block">
        <Text size="sm" text="4. Come back here and press Check again: Sign comes back when the build is current." />
      </LabelledStack>
      <LabelledStack direction="block">
        <ButtonAction label="Check again" variant="secondary" size="sm" disabled={checking} onClick={again} />
      </LabelledStack>
      <Collapsible title="Show more">
        <VerticalStack gap="gap-1">
          {versionDetail !== undefined && !/^your extension \S+, this page expects \S+$/.test(versionDetail) && <Text size="sm" tone="muted" text={`Version check: ${versionDetail}.`} />}
          <Text size="sm" tone="muted" text={`Reported: ${build}. Expected: ${needed ?? 'unknown'}. Installed in the folder: ${route.installedVersion ?? 'unknown'}.`} />
          {coverage.missing.length > 0 && <Text size="sm" tone="muted" text={`Not signed by this build: ${coverage.missing.join(', ')}.`} />}
          {technical !== undefined && <Text size="sm" tone="muted" text={technical} />}
        </VerticalStack>
      </Collapsible>
    </VerticalStack>
  );
}
