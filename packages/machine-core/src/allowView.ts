import { authorize, batchAllowFix, effectiveList, SHELLS,type Decision, type PolicyBody, type PolicyMode, type Shell } from './policy.js';
import type { Platform } from './typedParams.js';

// D-LOG-14: what a target T allows ONE peer S, cut from the policy of T, and the shell loop that decides a command against a policy. No I/O.

/**
 * The policy body of T cut down to S: the list that applies to S (its own, else the default list) becomes the default list and no other peer is kept, so the view
 * says nothing about what T allows anyone else. Aliases, deny list and version stay. It is a plain policy body: `authorize` and `assertPolicyBody` read it as is.
 */
export function allowViewFor(body: PolicyBody, peerUuid: string): PolicyBody {
  return { ...body, defaults: effectiveList(body, peerUuid).entries, peers: {} };
}

export type ShellDecision = { allowed: true; decision: Extract<Decision, { allowed: true }>; shell: Shell } | { allowed: false; refusal: Exclude<Decision, { allowed: true }> };

/**
 * An alias command carries no shell: the first shell of `shells` whose list allows it decides (a deny entry or a bad alias ends the search, they do not depend on the
 * shell). The ONE decision of the apply of a replicated command and of the pre-check of `machine distribute`; `authorize` is the rule of `machine run`.
 */
export function authorizeInShells(
  body: PolicyBody,
  peerUuid: string,
  command: string,
  shells: readonly Shell[],
  now: number,
  usage: (key: string) => number,
  mode: PolicyMode,
  selfName: string,
  platform: Platform,
  actor?: string,
): ShellDecision {
  let first: Exclude<Decision, { allowed: true }> | undefined;
  for (const shell of shells) {
    const d = authorize(body, peerUuid, { shell, command, ...(actor === undefined ? {} : { actor }) }, now, usage, mode, selfName, platform);
    if (d.allowed) {
      return { allowed: true, decision: d, shell };
    }
    first ??= d;
    if (d.reason === 'deny-listed' || d.reason === 'unknown-alias' || d.reason === 'invalid-alias' || d.reason === 'invalid-request') {
      return { allowed: false, refusal: d };
    }
  }
  if (first === undefined) {
    throw new Error(`no shell to try (shells: ${SHELLS.join(', ')} are the known ones)`);
  }
  return { allowed: false, refusal: first };
}

export interface DistributePrediction {
  /** Machines whose held view says no: the cause as the target words it, and the allow command that fixes it (absent when the cause already names its own fix). */
  refused: Array<{
    name: string;
    cause: string;
    fix?: string;
    /** The policy the machine was judged on. `signedHere`: the copy this machine signed and the target acknowledged, newer than the list the target sent. */
    checked?: { version: number; issuedAt: number; signedHere?: boolean };
  }>;
  /** Machines with no view held: nothing is known, the apply side decides. */
  unknown: string[];
}

/**
 * The optimistic pre-check of `machine distribute`: would each OTHER machine allow `command` for `self`, judged on the view it sent (`views`, by uuid), with the same
 * decision as the apply side. No network, and nothing is counted: limits (`times`) are not predicted. Display data, it grants nothing.
 */
export function predictDistribute(machines: ReadonlyArray<{ uuid: string; name: string }>, views: Readonly<Record<string, PolicyBody | undefined>>, command: string, self: string, shells: readonly Shell[], now: number, actor?: string): DistributePrediction {
  const out: DistributePrediction = { refused: [], unknown: [] };
  for (const m of machines) {
    const view = views[m.uuid];
    if (view === undefined) {
      out.unknown.push(m.name);
      continue;
    }
    // The platform of the peer is not known here: the shells its own list uses come first (so the fix names a shell that exists there), then the others.
    const own = [...new Set(view.defaults.map((e) => e.shell))];
    const tried = [...own, ...shells.filter((s) => !own.includes(s))];
    const judged = authorizeInShells(view, self, command, tried, now, () => 0, 'admin', m.name, 'posix', actor);
    if (judged.allowed) {
      continue;
    }
    const r = judged.refusal;
    const allowable = r.reason === 'not-listed' || r.reason === 'expired' || r.reason === 'exhausted';
    const fix = actor === undefined ? `machine admin allow ${m.name} --shell ${tried[0] as string} -- ${command}` : batchAllowFix(m.name);
    out.refused.push({ name: m.name, cause: r.message, ...(allowable ? { fix } : {}), checked: { version: view.version, issuedAt: view.issuedAt } });
  }
  return out;
}
