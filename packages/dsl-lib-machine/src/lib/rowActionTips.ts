// What each icon of the Actions column of the Requests table does, per kind of row, in one short sentence: the tooltip says what the action DOES and changes, never only its name.
// Allow, Deny and Dismiss look alike to the owner; these sentences are what tells them apart. No React, no I/O.

export type RowActionKind = 'held' | 'set' | 'refused' | 'notice';

export interface RowActionTips {
  allow: string;
  /** Absent: the row has no Deny. */
  deny?: string;
  /** Absent: the row has no Dismiss. */
  dismiss?: string;
}

const ALLOW_FOR = 'for the lifetime of "Allow for"';

export function rowActionTips(kind: RowActionKind): RowActionTips {
  switch (kind) {
    case 'held':
      return { allow: `Sign this command as allowed, ${ALLOW_FOR}.`, deny: 'Refuse this request: the caller who waits is told no (you may give a reason).' };
    case 'set':
      return { allow: `Sign the ticked entries as allowed, ${ALLOW_FOR}.`, deny: 'Refuse the whole set: the caller who waits is told no (you may give a reason).' };
    case 'refused':
      return { allow: `Sign this command as allowed, ${ALLOW_FOR}.`, deny: 'Hide this row in this browser. Nothing is signed or sent: nobody waits for an answer.' };
    case 'notice':
      return { allow: `Sign this command as allowed, ${ALLOW_FOR}.`, dismiss: 'Remove this report from this machine. Local only: nothing is signed or sent, nobody is answered.' };
  }
}
