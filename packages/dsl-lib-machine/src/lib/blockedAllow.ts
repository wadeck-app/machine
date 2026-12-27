// What the Requests page says, in plain words, on a row whose Allow cannot work here (MACH-212, T5). No React, no I/O.

export interface BlockedInput {
  /** The machine the request is for. */
  machine: string;
  /** The terminal command that does the Allow (`machine policy allow ...` or `machine admin allow ...`). */
  nextCommand: string;
  /** The sentence of the backend about where to run it (may be empty on an older module). */
  nextWhere: string;
}

const isLocalMode = (nextCommand: string): boolean => nextCommand.startsWith('machine policy ');

/** The reason shown ON the row (not a tooltip) next to the disabled Allow. */
export function blockedReason(i: BlockedInput): string {
  if (isLocalMode(i.nextCommand)) {
    return `${i.machine} manages its own allow list: approve it on that machine.`;
  }
  return i.nextWhere !== '' ? i.nextWhere : `This page cannot sign for ${i.machine}: run the command below in a terminal on the admin machine.`;
}

/** The two commands that decide a whole set on a machine that manages its own allow list (run on that machine). */
export function localSetCommands(setId: string): { approve: string; refuse: string } {
  const id = setId.slice(0, 8);
  return { approve: `machine policy allow-set ${id} --all-entries`, refuse: `machine policy deny-set ${id}` };
}
