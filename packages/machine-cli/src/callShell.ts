// The shell of a call that gave no --shell comes from the TARGET (MACH-248): the policy recorded HERE for that peer says which shells are signed for it.
// The decision is `resolveCallShell` (machine-core, pure); this file only reads the record and reports a record that cannot be read.

import { effectiveList, resolveCallShell, type CallShellResult, type CommandAlias, type PolicyEntry, type Shell } from '@wadeck-app/machine-core';
import { recordedPolicy } from './allowedView.js';

export interface CallShellTarget {
  uuid: string;
  name: string;
  /** What the user typed for the machine (the fix repeats it). */
  reference: string;
}

/** `resolveCallShell` fed with the policy recorded here for `target`. An unreadable record is said (`warn`) and the target is then treated as unknown: never skipped silently. */
export function chooseCallShell(configDir: string, selfUuid: string, target: CallShellTarget, o: { explicit: string | undefined; peerDefault: Shell | undefined; command: string | undefined }, warn: (text: string) => void): CallShellResult {
  let entries: PolicyEntry[] | undefined;
  let aliases: readonly CommandAlias[] | undefined;
  // The record is only useful when nothing more explicit decides the shell.
  if (o.explicit === undefined && o.peerDefault === undefined) {
    try {
      const record = recordedPolicy(configDir, target.uuid);
      if (record !== undefined) {
        entries = effectiveList(record.body, selfUuid).entries;
        aliases = record.body.aliases;
      }
    } catch (e) {
      warn(`the policy record of ${target.name} could not be read, so its shell cannot be taken from what is signed for it: ${(e as Error).message}`);
    }
  }
  return resolveCallShell({ explicit: o.explicit, peerDefault: o.peerDefault, callerPlatform: process.platform, entries, aliases, command: o.command, peerName: target.name, reference: target.reference });
}
