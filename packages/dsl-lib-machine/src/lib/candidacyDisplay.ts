import type { BadgeVariant } from '@wadeck-app/dsl-ui';
import type { CandidacyTableRow } from '../components/CandidaciesTable.js';
import { statusHeadlineOf } from './problemHeadline.js';

// What the Candidacies table says of a row without a screen: the variant of its status badge and the markdown of its expansion.

export function statusVariant(r: { statusText: string; problems: readonly string[] }): BadgeVariant {
  if (r.problems.length > 0) {
    return 'danger';
  }
  if (r.statusText.startsWith('Approved')) {
    return 'success';
  }
  if (r.statusText.startsWith('Relay status')) {
    return 'default';
  }
  return 'warning';
}

// Why an expired candidacy has no Reject: the relay drops a candidacy when it expires and answers 404 to a decision on it (poc-node lib/machines/store.js, getCandidacy), so
// there is nothing to reject; the candidate posts a new one.
const NOTHING_TO_REJECT = '- Nothing to reject: the relay drops an expired candidacy and refuses a decision on it. The candidate runs `machine join --resume` to post a new one.';

// The row expansion: the whole name (the cell cuts it), the status sentence when the cell shows only its headline, then the details of the module.
export function expansionText(row: CandidacyTableRow): string {
  // The details of the module start with the name already: it is added only when they do not carry it (never twice).
  const lines = /^- name: /m.test(row.bindingText) ? [] : [`- name: ${row.name}`];
  if (statusHeadlineOf(row) !== row.statusText) {
    lines.push(`- status: ${row.statusText}`);
  }
  if (!row.canDecide && row.problems.some((p) => /is expired/.test(p))) {
    lines.push(NOTHING_TO_REJECT);
  }
  return `${lines.join('\n')}\n${row.bindingText}`;
}
