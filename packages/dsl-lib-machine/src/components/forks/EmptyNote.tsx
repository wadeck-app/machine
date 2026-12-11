import React from 'react';
import { devWarn } from './devWarn.js';

/**
 * @fork
 * @upstream EmptyState
 * @lacks a bordered, padded, centred block that says a list is empty and names the next step; the emptyMessage of DataTable is plain text in the table body and the table is not drawn at all when there is no row
 * @considered DataTable, Notice, Card
 */

/**
 * A padded, bordered, centred block that says a list is empty (an empty table header says nothing). Its content is text or a Text with inline code.
 * The classes are theme tokens, fixed, never passed in.
 *
 * @dsl-view-candidate status: incubating (used by one project only; no story or docs page yet; not proposed)
 * @registryCategory disposition
 * @registryTags empty state note placeholder
 */
export function EmptyNote({ testId, children }: { testId?: string; children?: React.ReactNode }) {
  if (children === undefined || children === null || children === false || children === '') {
    devWarn('[EmptyNote] children is empty: pass the text that says the list is empty and names the next step. An empty bordered block is drawn.');
  }
  return (
    <div {...(testId !== undefined ? { 'data-testid': testId } : {})} className="rounded border border-border px-4 py-10 text-center text-sm text-content">
      {children}
    </div>
  );
}
