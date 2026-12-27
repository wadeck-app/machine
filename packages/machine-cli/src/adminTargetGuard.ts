import { adminTargetModeVerdict } from '@wadeck-app/machine-core';
import { readPeerMode } from './peerModes.js';

/**
 * MACH-168 (b): called by the commands that sign a policy for ANOTHER machine (`admin allow | block | cmd-alias | allow-set`), BEFORE the passphrase. A target known to manage its
 * own allow list (policy mode local) is refused with the cause and the fix (the policy would be signed and then refused by the target); an unknown mode is one warning. `toSelf`:
 * the command already refuses a local machine itself. The mode comes from what the peer reported (`peer-modes.json`), or from `fresh` when the command has just read it.
 */
export function guardAdminTarget(o: { configDir: string; target: { uuid: string; name: string }; toSelf: boolean; command: string; local: string; now: number; warn: (text: string) => void; fresh?: 'admin' | 'local' }): void {
  if (o.toSelf) {
    return;
  }
  const read = o.fresh !== undefined ? { known: { mode: o.fresh, seenAt: o.now, source: 'machine requests' } } : readPeerMode(o.configDir, o.target.uuid);
  if ('problem' in read && read.problem !== undefined) {
    o.warn(`[warn] ${read.problem}\n`);
  }
  const verdict = adminTargetModeVerdict({ machine: o.target.name, command: o.command, local: o.local, now: o.now, known: read.known });
  if (verdict.kind === 'refuse') {
    throw new Error(`${verdict.cause}. Fix: ${verdict.fix}`);
  }
  if (verdict.kind === 'warn') {
    o.warn(verdict.text);
  }
}
