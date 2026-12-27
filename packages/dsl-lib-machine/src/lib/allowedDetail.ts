import type { AllowedEntryData } from '../components/AllowedList.js';

// What the Allowed page tells a person deciding about an allowed command, apart from what its columns already say (command, shell, lifetime, last use). Pure, no React, no I/O.
// Used by the variants of the row detail (A/B `allowed-detail`, see components/allowedDetailVariant.tsx).

export interface DetailFact {
  label: string;
  value: string;
  mono?: boolean;
}

/** Who may run the entry: the default list serves every trusted peer without a list of its own, an own list serves one peer. */
export const whoCanRun = (row: AllowedEntryData): string => (row.peerName === '' ? 'every trusted peer' : `only ${row.peerName}`);

/** How to withdraw the entry where the row has no button for it: the terminal command, or the reason there is none. Undefined where the buttons of the row do it. */
export function withdrawHint(row: AllowedEntryData, canEdit: boolean): { command: string } | { reason: string } | undefined {
  if (canEdit) {
    return undefined;
  }
  return row.removeCommand === '' ? { reason: 'sign the change on the admin machine' } : { command: row.removeCommand };
}

/** The facts worth a line, in reading order; a fact a column already says plainly (a permanent lifetime, an unknown last use) is left out. */
export function detailFacts(row: AllowedEntryData, canEdit: boolean): DetailFact[] {
  const facts: DetailFact[] = [{ label: 'Who', value: whoCanRun(row) }];
  if (row.expanded !== undefined && row.expanded !== '') {
    facts.push({ label: 'Runs', value: row.expanded });
  }
  if (row.typed) {
    facts.push({ label: 'Typed', value: 'each <placeholder> accepts only its type' });
  }
  if (row.limited || row.limitNote !== '') {
    facts.push({ label: 'Limit', value: row.limitNote === '' ? row.lifetimeText : `${row.lifetimeText} (${row.limitNote})` });
  }
  if (row.lastUsedAt !== null) {
    facts.push({ label: 'Last used', value: row.lastUsedText });
  }
  const hint = withdrawHint(row, canEdit);
  if (hint !== undefined) {
    facts.push('command' in hint ? { label: 'Withdraw', value: hint.command, mono: true } : { label: 'Withdraw', value: hint.reason });
  }
  return facts;
}

/** The parts of the one-line summary of a row: who, the limit when there is one, the last use when known. */
export function summaryParts(row: AllowedEntryData): string[] {
  const parts = [whoCanRun(row)];
  if (row.limited) {
    parts.push(row.lifetimeText);
  }
  if (row.lastUsedAt !== null) {
    parts.push(`used ${row.lastUsedText}`);
  }
  return parts;
}

/** What the edit and delete icons of a row do, in one sentence each (the tooltip says what the action DOES, like the icons of the Requests table). */
export function allowedActionTips(): { lifetime: string; delete: string } {
  return {
    lifetime: 'Change how long this command stays allowed: you sign the new lifetime, the counters start again.',
    delete: 'Withdraw this command: you sign the change, the machine then refuses it (or holds it for your answer).',
  };
}
