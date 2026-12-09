import React from 'react';

/**
 * @fork
 * @upstream FocusRegion
 * @lacks a named region of the page that takes the programmatic focus (tabIndex -1) and draws no focus ring around itself; no dsl-ui layout component takes a ref, a tab index or an aria-label
 * @considered Card, VerticalStack, HorizontalStack, Section
 */

// The focus goes to the region itself (a page that opens a panel under a table, a page that gets the focus back after a dialog): its name is read, nothing is
// outlined. The element is a plain block: what it holds lays itself out. The classes are fixed, never passed in.

export interface FocusRootProps {
  /** `section` for a named region of the page (the label is then the name read when it takes the focus). */
  as?: 'div' | 'section';
  /** The accessible name (aria-label). */
  label?: string;
  testId?: string;
  children?: React.ReactNode;
}

export const FocusRoot = React.forwardRef<HTMLElement, FocusRootProps>(function FocusRoot({ as = 'div', label, testId, children }, ref) {
  const Tag = as;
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
});
