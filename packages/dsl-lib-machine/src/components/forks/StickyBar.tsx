import React from 'react';

/**
 * @fork
 * @upstream none
 * @lacks a region stuck to the bottom of the page that holds a form and several rows of mixed content (stdin badges, a summary, the passphrase form); BulkActionsToolbar floating takes buttons only
 * @considered BulkActionsToolbar, ActionBar, Card
 */

// The bar of the batch Allow of the cards layout (A). The user dislikes it: it goes when layout B (the DataTable batch bar) is confirmed.
// @formatter:off
const BAR = 'sticky bottom-0 z-10 flex flex-col gap-2 rounded-lg border border-primary bg-surface px-3 py-2 text-content shadow-lg';
// @formatter:on

export function StickyBar({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="region" aria-label={label} className={BAR}>
      {children}
    </div>
  );
}
