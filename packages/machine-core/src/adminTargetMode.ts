// MACH-168 (b): what an admin machine knows, BEFORE it asks its passphrase, of the allow list mode of the machine it is about to sign a policy for. A policy signed with the admin
// key is refused by a machine in mode `local` (hard rule 4, T-38 (d), `wrong-mode`): the passphrase would be spent on a signature nobody honors, silently. The mode a peer reports is
// DISPLAY data (T-83): it only decides what this machine says and refuses to start, it never authorizes anything and never lifts a refusal of the target.

import type { PolicyMode } from './policy.js';

export interface KnownTargetMode {
  mode: PolicyMode;
  /** Epoch seconds, on THIS machine, when the peer reported it. */
  seenAt: number;
  /** The command whose answer carried it, named to the person (`machine requests`). */
  source: string;
}

export type AdminTargetModeVerdict = { kind: 'ok' } | { kind: 'warn'; text: string } | { kind: 'refuse'; cause: string; fix: string };

function ageText(seenAt: number, now: number): string {
  const s = now - seenAt;
  if (s < 60) {
    return 'just now';
  }
  if (s < 3600) {
    return `${Math.floor(s / 60)} min ago`;
  }
  if (s < 86_400) {
    return `${Math.floor(s / 3600)} h ago`;
  }
  return `${Math.floor(s / 86_400)} days ago`;
}

/**
 * `known` undefined: the mode is not known (nothing recorded): a warning, the command goes on. `local`: refused before any passphrase, naming the cause, where the mode was read and
 * what to do instead. The fix names `machine requests <machine>` too: the record is refreshed by it, so a machine that gave its list back to the admin since is not refused for ever.
 */
export function adminTargetModeVerdict(i: { machine: string; command: string; /** What to run ON that machine instead, with its backticks: `machine policy block -- <command>`. */ local: string; now: number; known: KnownTargetMode | undefined }): AdminTargetModeVerdict {
  const { machine, known } = i;
  if (known === undefined) {
    return {
      kind: 'warn',
      text: `[warn] this machine does not know whether ${machine} manages its own allow list (policy mode local): if it does, it refuses a policy signed by the admin key and the signature is wasted. \`machine requests ${machine}\` reads its mode and remembers it\n`,
    };
  }
  if (known.mode !== 'local') {
    return { kind: 'ok' };
  }
  return {
    kind: 'refuse',
    cause: `${machine} manages its own allow list (policy mode local, read by \`${known.source}\` ${ageText(known.seenAt, i.now)}): it would refuse a policy signed with the admin key, so \`${i.command}\` signs nothing for it`,
    fix: `on ${machine} itself: ${i.local} (the local passphrase); or \`machine policy delegate\` there to give the list back to the admin. If ${machine} gave its list back since, \`machine requests ${machine}\` refreshes what this machine remembers. Nothing was signed`,
  };
}
