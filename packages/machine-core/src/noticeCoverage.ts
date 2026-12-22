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
    if (covered) removed.push(n);
    return !covered;
  });
  return { list: kept, removed };
}
