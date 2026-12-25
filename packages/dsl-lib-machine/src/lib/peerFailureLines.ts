import { peerFailureKind } from './peerFailureWording.js';

// The line of a machine of the Requests page that did not answer, with the action that fits its cause (MACH-214, T7). Only the causes the owner can fix from the page; the others are
// told by the chip of the strip. The technical cause is `cause`, shown behind an info button, never in the line. No React, no I/O.

export interface PeerFailureLine {
  name: string;
  /** The machine (uuid): what Wake asks the daemon to wake. Absent when the caller did not give it (then there is no Wake). */
  uuid?: string;
  line: string;
  /** Retry is offered (an unreachable machine). A machine that does not list this one has no Retry: Unlock (controls above the lists) is its way, and Refresh reads again. */
  retry: boolean;
  /** Wake is offered (MACH-250): a machine that did not answer may be asleep. Only the click of the person sends a wake signal. */
  wake?: boolean;
  /** The technical message of the daemon, for the info button. */
  cause: string;
  /** A command that fixes it, shown in a copy block. */
  command?: string;
  commandNote?: string;
}

export interface PeerFailureInput {
  name: string;
  uuid?: string;
  message: string;
  /** Something is listed for this machine from what is kept here (MACH-250): `asOf` is when its last good read was ("3 h ago"); absent: it was never read, only what was sent to it is listed. */
  kept?: { asOf?: string };
}

export function peerFailureLines(failures: ReadonlyArray<PeerFailureInput>, ctx: { self: string; unlocked: boolean }): PeerFailureLine[] {
  const out: PeerFailureLine[] = [];
  for (const f of failures) {
    const kind = peerFailureKind(f.message);
    const base = { name: f.name, ...(f.uuid === undefined ? {} : { uuid: f.uuid }), cause: f.message };
    const shown = f.kept === undefined ? undefined : f.kept.asOf === undefined ? 'what you sent it is shown, nothing else is known about it.' : `its requests are shown as they were ${f.kept.asOf}, with what you sent it since.`;
    if (kind === 'unreachable') {
      out.push({ ...base, line: shown === undefined ? `${f.name} is unreachable: its requests are not shown.` : `${f.name} did not answer: ${shown}`, retry: true, ...(f.uuid === undefined ? {} : { wake: true }) });
    } else if (kind === 'asleep') {
      // The cause says a wake signal was sent and nothing answered: that is all it proves.
      out.push({ ...base, line: `${f.name} did not answer a wake signal: it is asleep or off.${shown === undefined ? ' Its requests are not shown.' : ` ${shown.charAt(0).toUpperCase()}${shown.slice(1)}`}`, retry: true, ...(f.uuid === undefined ? {} : { wake: true }) });
    } else if (kind === 'pin') {
      out.push({ ...base, line: `${f.name}: the app-core PIN was not entered, so its requests are not read. Press Retry and enter the PIN, or ask the owner of the module route to make listing PIN-free.`, retry: true });
    } else if (kind === 'needs-key') {
      out.push({
        ...base,
        line: `${f.name} does not send its requests to ${ctx.self}, so they are not shown.${ctx.unlocked ? '' : ' Unlock the admin key to read them now.'}`,
        retry: false,
        command: `machine admin notify-to ${ctx.self}`,
        commandNote: 'Run it on the admin machine. It REPLACES the list: add every machine that must keep receiving notices (see `machine admin notify-to --list`).',
      });
    }
  }
  return out;
}
