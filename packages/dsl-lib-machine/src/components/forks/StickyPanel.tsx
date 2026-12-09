import React from 'react';

/**
 * @fork
 * @upstream none
 * @lacks the details panel of a table row expansion that stays at the left edge and within the screen width while the table scrolls sideways; DataTable expansion gives the full table width to its content
 * @considered DataTable, Collapsible, Card
 */

// Sticky and bounded: on a narrow screen the table scrolls sideways and the text would otherwise run under the edge.
// @formatter:off
const DETAILS = 'sticky left-0 flex max-w-[calc(100vw-9rem)] flex-col gap-1 text-sm';
// @formatter:on

export function StickyPanel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className={DETAILS}>
      {children}
    </div>
  );
}
