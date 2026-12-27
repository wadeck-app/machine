import { authorize, type PolicyBody } from './policy.js';
import type { StoredNotice } from './requestNotice.js';
import type { Platform } from './typedParams.js';
import type { Shell } from './policy.js';

/** The rules a shell is judged with (reserved device names): cmd and ps are windows, the others posix. */
const platformOfShell = (shell: Shell): Platform => (shell === 'cmd' || shell === 'ps' ? 'windows' : 'posix');

export interface CoveredNotices {
  list: StoredNotice[];
  removed: StoredNotice[];
}

/**
 * Stored notices after a policy of ONE machine is in force there: a REFUSED notice of that machine whose shell and command the policy now allows for the
 * caller that was refused (`authorize`, the matcher of the target: its list, deny list, aliases, typed entries, expiry) is no longer something to Allow,
 * so it goes. Kept: other machines, held notices (a caller is waiting), truncated commands (the text is not the whole command), and what the policy still
 * refuses. A call limit cannot be judged here (the counter lives on the target): it counts as unused. Pure: the caller writes `list`.
 */
export function dropCoveredNotices(list: StoredNotice[], policy: PolicyBody, now: number): CoveredNotices {
  const removed: StoredNotice[] = [];
  const kept = list.filter((n) => {
    const covered =
      n.machine === policy.target &&
      n.state === 'refused' &&
      !n.commandTruncated &&
      authorize(policy, n.peer, { shell: n.shell, command: n.command }, now, () => 0, 'admin', n.machineName, platformOfShell(n.shell)).allowed;
    if (covered) {
      removed.push(n);
    }
    return !covered;
  });
  return { list: kept, removed };
}

/**
 * Whether the stored notices may be cleared with `delivered`, a policy the target ACKNOWLEDGED (a retried delivery): only when it is exactly the policy recorded here for that
 * machine. A newer recorded version means the acknowledged one is not the latest and the newer one is not proven in force; no record, an older one or another machine means the
 * comparison is meaningless. Never cleared on a guess: the reason says what was left and the way out.
 */
export function mayClearWith(delivered: PolicyBody, recorded: PolicyBody | undefined): { ok: true } | { ok: false; reason: string } {
  if (recorded === undefined) {
    return { ok: false, reason: `no recorded policy for this machine to compare the delivered version ${delivered.version} with: the stored request notices were left as they are, dismiss them on the Requests page` };
  }
  if (recorded.target === delivered.target && recorded.version === delivered.version) {
    return { ok: true };
  }
  if (recorded.target === delivered.target && recorded.version > delivered.version) {
    return { ok: false, reason: `the policy version ${delivered.version} that was delivered is not the latest one signed here (version ${recorded.version}): the stored request notices were left as they are, dismiss them on the Requests page or deliver the latest policy` };
  }
  return { ok: false, reason: `the recorded policy (version ${recorded.version}) does not match the delivered version ${delivered.version}: the stored request notices were left as they are, dismiss them on the Requests page` };
}
