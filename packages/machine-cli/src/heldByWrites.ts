import { commandForHint, entryText, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import { currentPolicyLayers } from './network.js';
import { entriesKeptByWrites } from './policyWrites.js';

// MACH-382: a command allowed by a signed write is applied on top of any whole policy, so a whole policy cannot remove it. Only the machine that holds the writes
// knows which ones: it computes them here, for itself and in the answer to a `policy-read`.

/** A default entry that a whole policy cannot remove, and the command that does. */
export interface HeldByWrite {
  shell: string;
  text: string;
  removeWith: string;
}

/** Places in `current.defaults` of the entries the retained writes of THIS machine keep. A store that cannot be read throws. */
export function keptByWrites(configDir: string, current: PolicyBody, now: number): number[] {
  if (current.defaults.length === 0) {
    return [];
  }
  const { layers, who } = currentPolicyLayers(configDir, now);
  const kept = entriesKeptByWrites(configDir, layers, who, { ...current, defaults: [] }, current.defaults);
  return current.defaults.flatMap((e, at) => (kept.includes(e) ? [at] : []));
}

export const heldByWrite = (machine: string, e: PolicyEntry): HeldByWrite => ({
  shell: e.shell,
  text: entryText(e),
  removeWith: `machine admin allow ${machine} --remove --shell ${e.shell} -- ${commandForHint(entryText(e))}`,
});
