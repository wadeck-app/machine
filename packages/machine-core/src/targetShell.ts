import { type Shell } from './policy.js';
import { type Platform } from './typedParams.js';

/** The platform a shell implies (cmd and ps: windows; sh and bash: posix). */
export const platformOfShell = (shell: Shell): Platform => (shell === 'cmd' || shell === 'ps' ? 'windows' : 'posix');

export interface TargetShellInput {
  verb: 'allow' | 'block';
  /** What the user typed for the machine: the fix repeats it. */
  reference: string;
  targetName: string;
  toSelf: boolean;
  /** `process.platform` of THIS machine: only used when it is the target. */
  selfPlatform: string;
  /** The default shell of that peer on this machine (connections.json), set by the user: the only fact about a remote platform. */
  peerDefault?: Shell | undefined;
  explicit?: Shell | undefined;
}

export type TargetShellResult =
  | { ok: true; shell: Shell; said?: string; warn?: string }
  | { ok: false; cause: string; fix: string };

const SELF_NAMES: Readonly<Record<string, string>> = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' };
const FIX_SHELLS = 'cmd or ps on Windows, sh or bash on Linux or macOS';

/**
 * The shell of an entry that is signed for ANOTHER machine (`machine admin allow|block`). The shell is part of the exact entry and a wrong one is
 * unrunnable, so it is never guessed from the platform of the machine that signs: it comes from `--shell`, else from what is known of the target
 * (this machine when it is the target, else the default shell set for that peer), else it is a failure. Pure: no I/O.
 */
export function resolveTargetShell(i: TargetShellInput): TargetShellResult {
  const command = `machine admin ${i.verb}`;
  const known = i.toSelf
    ? { platform: platformOfShell(i.selfPlatform === 'win32' ? 'cmd' : 'sh'), name: SELF_NAMES[i.selfPlatform] ?? i.selfPlatform }
    : i.peerDefault !== undefined ? { platform: platformOfShell(i.peerDefault), name: undefined } : undefined;

  if (i.explicit === undefined) {
    if (known === undefined) {
      return {
        ok: false,
        cause: `the platform of "${i.targetName}" is not known on this machine, so its shell is not guessed (a command signed with the wrong shell is refused as not-listed, or cannot run there)`,
        fix: `${command} ${i.reference} --shell <cmd|ps|sh|bash> -- <command> (${FIX_SHELLS}), or once for every command: machine peer connect ${i.reference} --shell <shell>`,
      };
    }
    if (i.toSelf) {
      const shell: Shell = known.platform === 'windows' ? 'cmd' : 'sh';
      return { ok: true, shell, said: `shell "${shell}": this machine is the target and runs ${known.name as string}; --shell overrides it` };
    }
    const shell = i.peerDefault as Shell;
    return { ok: true, shell, said: `shell "${shell}": the default of "${i.targetName}" on this machine (machine peer connect ${i.reference} --shell); --shell overrides it` };
  }

  if (known === undefined || platformOfShell(i.explicit) === known.platform) {
    return { ok: true, shell: i.explicit };
  }
  const typedName = known.platform === 'windows' ? 'Linux/macOS' : 'Windows';
  if (i.toSelf) {
    const suggested: Shell = known.platform === 'windows' ? 'cmd' : 'sh';
    return {
      ok: false,
      cause: `shell "${i.explicit}" is a ${typedName} shell and "${i.targetName}" (this machine) runs ${known.name as string}: the entry could never run there`,
      fix: `${command} ${i.reference} --shell ${suggested} -- <command> (${known.platform === 'windows' ? 'cmd or ps on Windows' : 'sh or bash on Linux or macOS'})`,
    };
  }
  return {
    ok: true,
    shell: i.explicit,
    warn: `shell "${i.explicit}" is a ${typedName === 'Windows' ? 'Windows' : 'Linux/macOS'} shell but the default shell of "${i.targetName}" on this machine is "${i.peerDefault as Shell}" (a ${known.platform === 'windows' ? 'Windows' : 'Linux/macOS'} shell): the entry cannot run there if that machine is not ${typedName}. Fix: machine peer connect ${i.reference} --shell ${i.explicit}, if the default is the wrong one`,
  };
}
