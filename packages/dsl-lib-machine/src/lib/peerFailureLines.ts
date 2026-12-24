import { peerFailureKind } from './peerFailureWording.js';

// The line of a machine of the Requests page that did not answer, with the action that fits its cause (MACH-214, T7). Only the two causes the owner can fix from the page; the others are
// told by the chip of the strip. The technical cause is `cause`, shown behind an info button, never in the line. No React, no I/O.

export interface PeerFailureLine {
  name: string;
  line: string;
  /** Retry is offered (an unreachable machine). A machine that does not list this one has no Retry: Unlock (controls above the lists) is its way, and Refresh reads again. */
  retry: boolean;
  /** The technical message of the daemon, for the info button. */
  cause: string;
  /** A command that fixes it, shown in a copy block. */
  command?: string;
  commandNote?: string;
}

export function peerFailureLines(failures: ReadonlyArray<{ name: string; message: string }>, ctx: { self: string; unlocked: boolean }): PeerFailureLine[] {
  const out: PeerFailureLine[] = [];
  for (const f of failures) {
    const kind = peerFailureKind(f.message);
    if (kind === 'unreachable') {
      out.push({ name: f.name, line: `${f.name} is unreachable: its requests are not shown.`, retry: true, cause: f.message });
    } else if (kind === 'needs-key') {
      out.push({
        name: f.name,
        line: `${f.name} does not send its requests to ${ctx.self}, so they are not shown.${ctx.unlocked ? '' : ' Unlock the admin key to read them now.'}`,
        retry: false,
        cause: f.message,
        command: `machine admin notify-to ${ctx.self}`,
        commandNote: 'Run it on the admin machine. It REPLACES the list: add every machine that must keep receiving notices (see `machine admin notify-to --list`).',
      });
    }
  }
  return out;
}
