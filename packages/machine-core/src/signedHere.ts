import { lifeLabel, lifeWord } from './lifeStatus.js';

// What THIS machine signed for the other machines, as `machine requests` prints it (allow-flow-ux.md T3): the same words as the page (lifeStatus.ts). Pure text, no I/O.

export interface SignedHereRow {
  /** Name of the machine the policy is for. */
  machine: string;
  /** The version known installed there (the cache of this machine), if any. */
  installedVersion?: number;
  /** The newest version signed here and not confirmed by the machine. */
  pendingVersion?: number;
  /** `signed`: kept by the relay or handed over, not confirmed yet; `not-delivered`: the delivery failed, the policy is NOT in force. */
  pendingState?: 'signed' | 'not-delivered';
  /** Why a pending policy was not delivered (required for `not-delivered`). */
  cause?: string;
}

const WIDTH = 100;
const ascii = (t: string): string => t.replace(/[^\x20-\x7e]/g, '?');
const cut = (t: string, width: number): string => (t.length <= width ? t : `${t.slice(0, Math.max(0, width - 3))}...`);

export function layoutSignedHere(rows: readonly SignedHereRow[]): string[] {
  if (rows.length === 0) {
    return [];
  }
  const cells = rows.map((r) => {
    const name = ascii(r.machine);
    if (r.pendingVersion !== undefined) {
      const state = r.pendingState ?? 'signed';
      const label = state === 'not-delivered' ? lifeLabel({ state, ...(r.cause !== undefined ? { cause: ascii(r.cause) } : {}) }) : lifeWord('signed');
      const tail = state === 'signed' ? `(pending, not yet confirmed by ${name})` : r.installedVersion !== undefined ? `(v${r.installedVersion} installed)` : '';
      return { name, version: `v${r.pendingVersion}`, label, tail };
    }
    return { name, version: `v${r.installedVersion ?? 0}`, label: lifeWord('installed'), tail: '' };
  });
  const nameWidth = Math.min(20, Math.max(...cells.map((c) => c.name.length)));
  const versionWidth = Math.max(...cells.map((c) => c.version.length));
  const lines = ['SIGNED HERE  (policies this machine signed for other machines)'];
  for (const c of cells) {
    const head = `  ${cut(c.name, nameWidth).padEnd(nameWidth)}  ${c.version.padEnd(versionWidth)}  `;
    const tail = c.tail === '' ? '' : `  ${c.tail}`;
    // The label (it holds the cause) gives way before the version and the tail do.
    lines.push(`${head}${cut(c.label, Math.max(12, WIDTH - head.length - tail.length))}${tail}`.trimEnd());
  }
  if (rows.some((r) => r.pendingState === 'not-delivered')) {
    lines.push('A policy that is not delivered is NOT in force.', 'Read what the machine holds: `machine admin policy refresh <machine>`', 'Send the recorded one again: `machine admin resend --policy <file>`');
  }
  return lines;
}
