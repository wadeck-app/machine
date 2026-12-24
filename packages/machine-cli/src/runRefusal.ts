import { nextLines } from './nextBlock.js';
import { seeWaiting } from './pendingHint.js';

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
        `  ${seeWaiting(o.peerName)}`,
      ];
  return [...head, ...(o.notes.length === 0 ? [] : ['', ...o.notes])].join('\n');
}

export interface RunRefusalShortInput {
  peerName: string;
  why: string;
  allow?: { shell: string; quoted: string; reason: string; message: string };
  /** The Allow of a typed pattern that covers the command and every other value (runPattern.ts), when one fits. */
  patternAllow?: string;
  /** The target says the command is allowed under another shell: the fix is that shell, never a wider list. */
  otherShell?: boolean;
  /** What to do about this refusal when it is not an Allow (hold limit, old target, pending policy): becomes the Fix. */
  advice?: string;
  /** Everything else: for the log. */
  notes: string[];
}

export interface RunRefusalShort {
  cause: string;
  fix: string;
  /** For `out.detail` (the log, `--verbose`). */
  detail: string[];
}

/**
 * The refusal as the terminal shows it: `[fail] cause`, one `Fix:` line, the log path (out.fail). The long form (runRefusalText) stays the message of the
 * `--json` document; the owner's own-list variant and every note go to the log.
 */
export function runRefusalShort(o: RunRefusalShortInput): RunRefusalShort {
  const cause = `refused by ${o.peerName}: ${o.why}`;
  if (o.allow === undefined) {
    const shellFix = `run it with --shell <the shell named above>, or make it the default of ${o.peerName}: machine peer connect ${o.peerName} --shell <shell>`;
    return { cause, fix: o.advice ?? (o.otherShell === true ? shellFix : `nothing was run: ask the owner of ${o.peerName}, or change the command, then run it again`), detail: o.notes };
  }
  const exact = `machine admin allow ${o.peerName} --shell ${o.allow.shell} -- ${o.allow.quoted}`;
  const own = `if ${o.peerName} manages its own allow list, run on ${o.peerName}: machine policy allow --shell ${o.allow.shell} -- ${o.allow.quoted}; ${seeWaiting(o.peerName)}`;
  return {
    cause,
    fix: `on the admin machine run: ${o.patternAllow ?? exact}`,
    detail: [...(o.patternAllow === undefined ? [] : [`the exact command only: ${exact}`]), own, ...(o.advice === undefined ? [] : [o.advice]), ...o.notes],
  };
}
