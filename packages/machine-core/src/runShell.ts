import { SHELLS, commandForHint, entryMatches, type CommandAlias, type PolicyEntry, type Shell } from './policy.js';
import { platformOfShell } from './targetShell.js';

export interface CallShellInput {
  /** What the user typed for `--shell` (validated here). */
  explicit?: string | undefined;
  /** The default shell of that peer on this machine (connections.json), set by the user. */
  peerDefault?: Shell | undefined;
  /** `process.platform` of THIS machine: the last resort only. */
  callerPlatform: string;
  /** The entries of the policy recorded here for that peer (what is signed for this caller); undefined or empty when none is known. */
  entries?: readonly PolicyEntry[] | undefined;
  aliases?: readonly CommandAlias[] | undefined;
  /** The command of the call; absent for a manifest (only the shells of the entries count). */
  command?: string | undefined;
  peerName: string;
  /** What the user typed for the machine: the fix repeats it. */
  reference: string;
}

export type CallShellSource = 'explicit' | 'peer-default' | 'entry' | 'entries-shell' | 'entries-platform' | 'assumed';

export type CallShellResult =
  | { ok: true; shell: Shell; source: CallShellSource; /** Why, in one sentence, for the line that shows the shell. */ why: string }
  | { ok: false; cause: string; fix: string };

const ALL = '<cmd|ps|bash|sh>';

/**
 * The shell of a `machine run` / `--explain-pattern` / `batch-allow` that gave no `--shell` (MACH-248). The shell is part of the exact entry, so it comes
 * from the TARGET: `--shell`, else the default set for that peer, else the shell of the entry signed for it that matches the command (when several
 * shells match: a failure, never a pick), else what its entries say, and only when nothing is known of the target the platform of the caller, said
 * as an assumption with its fix. Pure: no I/O.
 */
export function resolveCallShell(i: CallShellInput): CallShellResult {
  if (i.explicit !== undefined) {
    if (!(SHELLS as readonly string[]).includes(i.explicit)) {
      throw new Error(`unknown shell "${i.explicit}": expected one of ${SHELLS.join(', ')}`);
    }
    return { ok: true, shell: i.explicit as Shell, source: 'explicit', why: '--shell' };
  }
  if (i.peerDefault !== undefined) {
    return { ok: true, shell: i.peerDefault, source: 'peer-default', why: `default of ${i.peerName}: machine peer connect ${i.reference} --shell; --shell overrides` };
  }
  const entries = i.entries ?? [];
  const quoted = i.command === undefined ? '<command>' : commandForHint(i.command);
  const fixWith = (shell: string): string => `machine run ${i.reference} --shell ${shell} -- ${quoted}`;
  if (entries.length > 0) {
    if (i.command !== undefined) {
      const command = i.command;
      const matching = SHELLS.filter((shell) => entries.some((e) => e.shell === shell) && entries.some((e) => e.shell === shell && entryMatches(e, { shell, command }, platformOfShell(shell), i.aliases)));
      if (matching.length === 1) {
        return { ok: true, shell: matching[0] as Shell, source: 'entry', why: `the entry signed for ${i.peerName} that matches this command is signed for ${matching[0] as string}; --shell overrides` };
      }
      if (matching.length > 1) {
        return {
          ok: false,
          cause: `the command ${JSON.stringify(command)} is allowed for ${i.peerName} under several shells (${matching.join(', ')}): the shell is part of the exact entry and is not guessed`,
          fix: `${fixWith(matching[0] as string)} (or --shell ${matching.slice(1).join(' / ')})`,
        };
      }
    }
    const shells = SHELLS.filter((s) => entries.some((e) => e.shell === s));
    if (shells.length === 1) {
      return { ok: true, shell: shells[0] as Shell, source: 'entries-shell', why: `every entry signed for ${i.peerName} is for ${shells[0] as string}; --shell overrides` };
    }
    const platforms = new Set(shells.map(platformOfShell));
    if (platforms.size === 1) {
      const shell: Shell = platforms.has('windows') ? 'cmd' : 'sh';
      return { ok: true, shell, source: 'entries-platform', why: `the entries signed for ${i.peerName} are for ${shells.join(' and ')} (${platforms.has('windows') ? 'Windows' : 'Linux/macOS'}); --shell overrides` };
    }
    return {
      ok: false,
      cause: `the entries signed for ${i.peerName} are for both Windows and Linux/macOS shells (${shells.join(', ')}) and none matches this command: the shell is not guessed`,
      fix: fixWith(ALL),
    };
  }
  const shell: Shell = i.callerPlatform === 'win32' ? 'cmd' : 'sh';
  return {
    ok: true,
    shell,
    source: 'assumed',
    why: `assumed: the platform of this machine, nothing is known of the platform of ${i.peerName} here; if it differs: ${fixWith(ALL)}, or once: machine peer connect ${i.reference} --shell <shell>`,
  };
}
