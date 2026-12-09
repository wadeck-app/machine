import React from 'react';

/**
 * @fork
 * @upstream EmptyState
 * @lacks a bordered, padded, centred block that says a list is empty and names the next step; the emptyMessage of DataTable is plain text in the table body and the table is not drawn at all when there is no row
 * @considered DataTable, Notice, Card
 */

// Nothing pending: a padded block that says it (an empty table header says nothing). Its content is text or a Text with inline code.
export function EmptyNote({ testId, children }: { testId?: string; children: React.ReactNode }) {
  return (
    <div {...(testId !== undefined ? { 'data-testid': testId } : {})} className="rounded border border-border px-4 py-10 text-center text-sm text-content">
      {children}
    </div>
  );
}
