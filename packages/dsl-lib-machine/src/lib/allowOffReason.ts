import { blockedReason } from './blockedAllow.js';

// Why an Allow is greyed out, in plain words that say what to do (MACH-204). No React, no I/O. Same sentence as the one written on the row (blockedAllow.ts) when the machine cannot sign here.

interface Facts {
  expired: boolean;
  isSet: boolean;
  /** The machine of the row can be signed for from this page. */
  canAllow: boolean;
  /** The machine the row is for. */
  to: string;
  /** The note of the backend about the machine (may be empty). */
  allowOff: string;
  src: { kind: 'held' | 'refused'; row?: { nextCommand: string; nextWhere: string } } | { kind: 'set'; item?: { noAdminCommand?: boolean; allowNote?: string } };
}

/** The greyed-out Allow of the batch bar (nothing selected can be allowed). */
export const BAR_ALLOW_OFF = 'Select a request that is still waiting, or open a set and tick its commands.';
/** The greyed-out Deny of the batch bar. */
export const BAR_DENY_OFF = 'Select a request that somebody is still waiting for.';

export function allowOffReason(f: Facts): string {
  if (f.expired) {
    return f.isSet ? `This set expired on ${f.to}: the caller has to send it again.` : 'This request is over: nobody is waiting for an answer any more.';
  }
  if (!f.canAllow) {
    if (f.src.kind === 'set') {
      return f.src.item?.noAdminCommand === true ? `${f.to} manages its own allow list: approve this set on that machine.` : (f.src.item?.allowNote ?? '') !== '' ? (f.src.item?.allowNote as string) : `This page cannot sign for ${f.to}.`;
    }
    const row = f.src.row;
    if (row !== undefined) {
      return blockedReason({ machine: f.to, nextCommand: row.nextCommand, nextWhere: row.nextWhere });
    }
    return f.allowOff !== '' ? f.allowOff : `This page cannot sign for ${f.to}.`;
  }
  return f.isSet ? 'Open this set and tick the commands to allow.' : `Allow is not possible for this request on ${f.to} right now.`;
}
