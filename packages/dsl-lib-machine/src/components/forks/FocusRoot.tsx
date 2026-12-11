import React from 'react';
import { devWarn } from './devWarn.js';

/**
 * @fork
 * @upstream FocusRegion
 * @lacks a named region of the page that takes the programmatic focus (tabIndex -1) and draws no focus ring around itself; no dsl-ui layout component takes a ref, a tab index or an aria-label
 * @considered Card, VerticalStack, HorizontalStack, Section
 */

// The focus goes to the region itself (a region that opens a panel, a page that gets the focus back after a dialog): its name is read, nothing is
// outlined. The element is a plain block: what it holds lays itself out. The classes are fixed, never passed in.

export interface FocusRootProps {
  /** `section` for a named region of the page (the label is then the name read when it takes the focus). Any other value is reported and a `div` is drawn. */
  as?: 'div' | 'section';
  /** The accessible name (aria-label). */
  label?: string;
  testId?: string;
  /** The element, to call `focus()` on it. */
  ref?: React.Ref<HTMLElement>;
  children?: React.ReactNode;
}

/**
 * A block that is not in the tab order but can be given the focus by a script, with no focus ring. Not interactive: it is a landing point, never a control.
 *
 * @dsl-view-candidate status: incubating (used by one project only; no story or docs page yet; not proposed)
 * @registryCategory disposition
 * @registryTags focus region landmark
 */
export function FocusRoot({ as = 'div', label, testId, ref, children }: FocusRootProps) {
  let Tag: 'div' | 'section' = as;
  if (as !== 'div' && as !== 'section') {
    devWarn(`[FocusRoot] as expects "div" or "section" but received ${JSON.stringify(as)}: a "div" is drawn.`);
    Tag = 'div';
  }
  return (
    <Tag
      ref={ref as React.Ref<never>}
      tabIndex={-1}
      {...(label !== undefined ? { 'aria-label': label } : {})}
      {...(testId !== undefined ? { 'data-testid': testId } : {})}
      className="focus:outline-none"
    >
      {children}
    </Tag>
  );
}
