import React from 'react';
import { HeaderActions, InfoTip } from '@wadeck-app/dsl-ui';

export interface PageInfoTipProps {
  /** What the page is for, 12 words at most (the page has no paragraph for it). */
  text: string;
  /** The accessible name of the button, "About: <page>". */
  label: string;
}

/**
 * The "i" button beside the title of a page (in the breadcrumb row of the shell, like the key chip): what the page is for, in a tooltip instead of a
 * paragraph. Put it right after the PageHeader, before the AdminKeyChip, so it stays next to the page name.
 *
 * @registryCategory atomic
 * @registryTags page title info tooltip header
 */
export function PageInfoTip({ text, label }: PageInfoTipProps) {
  return (
    <HeaderActions>
      <InfoTip label={label} text={text} />
    </HeaderActions>
  );
}
