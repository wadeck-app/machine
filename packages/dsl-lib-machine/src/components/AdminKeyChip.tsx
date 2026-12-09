import React from 'react';
import { ExtensionKeyChip } from './ExtensionKeyChip.js';
import { UnlockedKeyBar } from './UnlockedKeyBar.js';

// No props: the interface exists so that the registry generator does not take the component for a container of children.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface AdminKeyChipProps {}

/**
 * The admin key chip of a page: "Key unlocked 59:55" with its Lock button and the choice of how long the key stays unlocked, drawn at the right end of
 * the breadcrumb row of the shell, after the page name. Nothing where it is written, and nothing at all while the key is locked. Put it once right after
 * the PageHeader of a page (a second one in the page is not drawn).
 *
 * @registryCategory atomic
 * @registryTags admin key lock chip header
 */
export function AdminKeyChip(_props: AdminKeyChipProps) {
  // The page chip shows the key held in this page; the extension chip shows the one held by the extension (each draws nothing otherwise).
  return (
    <>
      <UnlockedKeyBar variant="chip" />
      <ExtensionKeyChip />
    </>
  );
}
