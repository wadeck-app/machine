import { nextLines } from './nextBlock.js';

// The text of a refused `machine run`: the reason on one line, the fix as commands on their own lines, then the notes.

export interface RunRefusalInput {
  peerName: string;
  /** `<reason>: <message>` as the peer said it (or the owner's denial text). Shown when there is no command to offer. */
  why: string;
  /** Set when the fix is an `allow` command (reason not-listed, the command is not allowed under another shell). */
  allow?: { shell: string; quoted: string; reason: string; message: string };
  /** Hold-limit advice, warnings, pending policy, list line: each is one line, shown after a blank line. */
  notes: string[];
}

export function runRefusalText(o: RunRefusalInput): string {
  const head = o.allow === undefined
    ? [`refused by ${o.peerName}: ${o.why}`]
    : [
        `refused by ${o.peerName} (${o.allow.reason})`,
        // The peer's own words: the only part that says whether the target manages its own allow list.
        `  ${o.allow.message}`,
        '',
        ...nextLines([`machine admin allow ${o.peerName} --shell ${o.allow.shell} -- ${o.allow.quoted}`], 'To allow it, on the admin machine:'),
        '',
        ...nextLines([`machine policy allow --shell ${o.allow.shell} -- ${o.allow.quoted}`], `If ${o.peerName} manages its own allow list, on ${o.peerName} instead:`),
      ];
  return [...head, ...(o.notes.length === 0 ? [] : ['', ...o.notes])].join('\n');
}
