import { actorEntryText, parseSetView,planSetAliases, planSetEntries, printable, shortDigest, type AdminSetView, type InputDeclaration, type PolicyBody, type SetEntryStatus, type Shell, getErrorMessage } from '@wadeck-app/machine-core';

// The sets of commands that callers asked for (allow-set-request.md, slice 3), as the Requests page shows them. The daemon returns the stored manifests; this file re-reads every
// one with the strict parser of machine-core (the admin machine never trusts a field the target computed), computes the status of each entry against the policy this machine last
// signed for the target, and turns them into rows. Display data and the starting selection only: a set grants nothing, the page signs the entries it shows and only the signed
// policy adds a right (hard rule 4). Every text is cut to printable ASCII here; the page shows it as text nodes only.

export interface SetEntryRow {
  /** 1-based position in the manifest (what `machine admin allow-set --entries` takes). */
  index: number;
  /** Display only. */
  id: string;
  shell: string;
  /** The exact command or the typed template, as it would be signed. */
  text: string;
  kind: 'exact' | 'typed';
  /** The FULL line a text with a command alias stands for, read with the table of the policy this machine signs (absent: no alias, or the alias is not defined: then the entry is refused). */
  expanded?: string;
  /** The aliases of the text that the set only PROPOSES (the policy does not define them): signing this entry also signs their definitions (#388). */
  proposed?: string[];
  why?: string;
  /** The lifetime hint of the caller: at most one of the two. */
  times?: number;
  for?: string;
  /** `50 calls`, `30d`, `permanent` or `no hint`. */
  hintText: string;
  /** Present when the hint is one the owner must see flagged (permanent, 50 calls or more, more than 7 days): asked by the caller, not decided by the owner. */
  flag?: string;
  stdin?: InputDeclaration;
  /** The entry allows MESSAGES to this actor, not a command (signed with the entry). */
  actor?: string;
  /** The same, in words, with the start command of the actor when it is known: shown before signing. */
  actorLine?: string;
  status: SetEntryStatus;
  note?: string;
  /** Can be signed now: `new`, `renew`, `different`. */
  pickable: boolean;
  /** Ticked when the card opens: what is new. `renew` and `different` need a look and start unticked. */
  selected: boolean;
}

/** A command alias definition the set proposes, in full, with the entries (1-based) that use it (none: it is allowable alone). A proposal grants nothing: only the policy the owner signs defines an alias. */
export interface ProposedAliasRow {
  name: string;
  text: string;
  usedBy: number[];
  /** False: the policy defines the name with ANOTHER text (changing a meaning widens existing entries silently); `note` has the fix. */
  pickable: boolean;
  note?: string;
}

/** `pending-delivery`: this machine asked and the peer has not answered yet; `as-of`: the last time the peer was known to hold it (epoch seconds, this machine's clock). */
export interface SetProvenance {
  kind: 'pending-delivery' | 'as-of';
  at: number;
}

export interface SetRow {
  id: string;
  name: string;
  tool?: string;
  /** The machine that asked (uuid) and its name. */
  peer: string;
  peerText: string;
  /** The 12 hex characters of the digest. */
  digest: string;
  why?: string;
  /** Seconds until the target ends the set, by the clock of the machine that holds it (never negative). */
  secondsLeft: number;
  /** Seconds between the ask and `holderNow`, by the clock of the machine that holds it (never negative): the unified table of the Requests page sorts on it. */
  askedSecondsAgo: number;
  /** The machine that holds the set and that the Allow signs a policy for. */
  machine: { uuid: string; name: string };
  entries: SetEntryRow[];
  /** The definitions the set proposes that the policy lacks (or defines otherwise: not tickable), sorted by name, used by an entry or not (absent: none). One the policy already defines with the same text is not listed: nothing to sign. */
  proposedAliases?: ProposedAliasRow[];
  /** Which entries start unticked and why, in one sentence; empty when none. */
  lookNote: string;
  /** Where this row comes from when the machine that holds the set did not answer (MACH-250): kept here, not read live. Absent: read live. */
  provenance?: SetProvenance;
  /** Present when the statuses were computed without the policy of the machine (no admin key here, unreadable policy record): they assume nothing is allowed yet. */
  statusNote?: string;
}

const clean = (text: string, max: number): string => printable(text, max);
const STATUS_LABEL: Partial<Record<SetEntryStatus, string>> = { renew: 'renew needed', different: 'different shell' };

/** The rows of the sets of one machine. `holderNow`: the clock of the machine that holds the sets (the times of a view are on that clock). */
export function setRows(views: readonly AdminSetView[], current: PolicyBody | undefined, machine: { uuid: string; name: string }, holderNow: number, statusNote?: string): SetRow[] {
  return views.map((v): SetRow => {
    const plan = v.entries.flatMap((e) => planSetEntries([e], v.declined, current, holderNow, e.shell === 'cmd' || e.shell === 'ps' ? 'windows' : 'posix', v.aliases));
    // Without a policy and with a note, it could not be read: the definitions are unknown. Without a note there is no policy yet: no actor is defined.
    const definitions = current ?? (statusNote === undefined ? {} : undefined);
    const actorOf = (actor: string): Pick<SetEntryRow, 'actor' | 'actorLine'> => ({ actor, actorLine: printable(actorEntryText(actor, definitions), 4096) });
    const entries: SetEntryRow[] = plan.map((p): SetEntryRow => ({
      index: p.index,
      id: clean(p.id, 40),
      shell: p.shell as Shell,
      text: p.text,
      kind: p.kind,
      ...(p.expanded === undefined ? {} : { expanded: p.expanded }),
      ...(p.proposed === undefined ? {} : { proposed: p.proposed }),
      ...(p.why === undefined ? {} : { why: clean(p.why, 200) }),
      ...(p.times === undefined ? {} : { times: p.times }),
      ...(p.for === undefined ? {} : { for: p.for }),
      hintText: p.hintText,
      ...(p.flag === undefined ? {} : { flag: p.flag }),
      ...(p.stdin === undefined ? {} : { stdin: p.stdin }),
      status: p.status,
      ...(p.note === undefined ? {} : { note: clean(p.note, 300) }),
      pickable: p.pickable,
      selected: p.pickable && p.status === 'new',
      ...(p.actor === undefined ? {} : actorOf(p.actor)),
    }));
    const look = entries.filter((e) => e.pickable && e.status !== 'new');
    const lookNote =
      look.length === 0
        ? ''
        : `Not ticked, they need a look: ${look.map((e) => `entry ${e.index} (${STATUS_LABEL[e.status] ?? e.status})`).join(', ')}. Tick one to sign it too; an entry that is neither ticked nor already allowed is marked declined for the caller.`;
    const proposedAliases: ProposedAliasRow[] = planSetAliases(v.entries, v.aliases, current).map((a) => ({ name: a.name, text: a.text, usedBy: a.usedBy, pickable: a.pickable, ...(a.note === undefined ? {} : { note: clean(a.note, 300) }) }));
    return {
      id: v.id,
      name: clean(v.name, 60),
      ...(v.tool === undefined ? {} : { tool: clean(v.tool, 60) }),
      peer: v.peer,
      peerText: clean(v.peerName, 100),
      digest: shortDigest(v.digest),
      ...(v.why === undefined ? {} : { why: clean(v.why, 200) }),
      secondsLeft: Math.max(0, v.expiresAt - holderNow),
      askedSecondsAgo: Math.max(0, holderNow - v.createdAt),
      machine,
      entries,
      ...(proposedAliases.length === 0 ? {} : { proposedAliases }),
      lookNote,
      ...(statusNote === undefined ? {} : { statusNote }),
    };
  });
}

export interface LoadedSets {
  sets: SetRow[];
  /** Why the sets may be incomplete (older daemon, unreadable file, a set that cannot be read, more sets than shown); empty when all is well. */
  setsError: string;
}

export interface LoadSetsInput {
  /** Calls a daemon command; rejects like `callDaemon`. */
  call: (command: string, payload?: unknown) => Promise<unknown>;
  /** The machine that holds the sets: this one. */
  machine: { uuid: string; name: string };
  now: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the page says when the policy of a machine cannot be read for the statuses: the reason and what that changes (the statuses assume nothing is allowed yet). */
export function withoutPolicyNote(machineName: string, cause: string): string {
  return `Statuses were computed without the policy of ${machineName} (${cause}): an entry that is already allowed there is shown as new, and signing it again changes nothing.`;
}

/** The policy this machine last signed for `machine`, through the daemon command `allowContext`; a note instead when it cannot be read. */
export async function policyForStatuses(call: LoadSetsInput['call'], machine: { uuid: string; name: string }): Promise<{ current?: PolicyBody; note?: string }> {
  try {
    const answer = await call('allowContext', { machine: machine.uuid });
    if (isObject(answer) && answer['ok'] === true) {
      const current = answer['current'];
      if (current === null || current === undefined) {
        return {};
      }
      if (isObject(current) && isObject(current['body'])) {
        return { current: current['body'] as unknown as PolicyBody };
      }
      return { note: withoutPolicyNote(machine.name, 'the daemon sent a policy in an unexpected shape') };
    }
    const reason = isObject(answer) && typeof answer['reason'] === 'string' ? answer['reason'] : 'refused';
    const text = isObject(answer) && typeof answer['message'] === 'string' ? answer['message'] : 'the daemon refused the allowContext command';
    return { note: withoutPolicyNote(machine.name, reason === 'no-admin-key' ? 'this machine holds no admin key, so it cannot sign for it anyway' : text) };
  } catch (e) {
    return { note: withoutPolicyNote(machine.name, getErrorMessage(e)) };
  }
}

/** The sets that wait on THIS machine (the daemon command `allowSetLocal`), as rows. Never throws: a failure is `setsError`, with the fix. */
export async function loadSets(input: LoadSetsInput): Promise<LoadedSets> {
  let answer: unknown;
  try {
    answer = await input.call('allowSetLocal', { op: 'open' });
  } catch (e) {
    const text = getErrorMessage(e);
    return { sets: [], setsError: /Unknown command/.test(text) ? `The daemon is older than this page and does not know allow sets: update it with \`machine cli update\` and restart it. Sets of commands asked for by callers are not shown until then.` : `The sets of commands that callers asked for could not be read: ${text}` };
  }
  if (!isObject(answer) || answer['ok'] !== true || answer['op'] !== 'open' || !Array.isArray(answer['sets'])) {
    const text = isObject(answer) && typeof answer['message'] === 'string' ? answer['message'] : 'the daemon answered something that is not a list of sets';
    return { sets: [], setsError: `The sets of commands that callers asked for could not be read: ${text}` };
  }
  const views: AdminSetView[] = [];
  let unreadable = 0;
  for (const raw of answer['sets']) {
    const view = parseSetView(raw);
    if (view === undefined) {
      unreadable += 1;
    } else {
      views.push(view);
    }
  }
  const problems: string[] = [];
  if (unreadable > 0) {
    problems.push(`${unreadable} set${unreadable === 1 ? '' : 's'} cannot be read and ${unreadable === 1 ? 'is' : 'are'} not shown (not shaped like a set: the daemon and this page are probably not the same version, or allow-sets.json is damaged; \`machine cli update\`, then delete allow-sets.json if it persists).`);
  }
  const total = typeof answer['total'] === 'number' ? answer['total'] : views.length;
  if (total > views.length + unreadable) {
    problems.push(`${total} sets wait on ${input.machine.name} but ${views.length} are shown: decide these first, then the others appear.`);
  }
  if (views.length === 0) {
    return { sets: [], setsError: problems.join(' ') };
  }
  const policy = await policyForStatuses(input.call, input.machine);
  return { sets: setRows(views, policy.current, input.machine, input.now, policy.note), setsError: problems.join(' ') };
}

export const NO_SETS: LoadedSets = { sets: [], setsError: '' };

/**
 * The sets a PEER reported in its `requests-list` answer (already read by the strict parser of machine-core in the daemon), as rows: the statuses are computed against the policy THIS
 * machine last signed for the peer (`allowContext`), and the time left on the clock of the peer (`answer.now`). Never throws.
 */
export async function remoteSets(input: { call: LoadSetsInput['call']; machine: { uuid: string; name: string }; answer: { now: number; sets?: AdminSetView[]; setsTotal?: number; setsError?: string } }): Promise<LoadedSets> {
  const { machine, answer } = input;
  const views = answer.sets ?? [];
  const problems: string[] = [];
  if (answer.setsError !== undefined && answer.setsError !== '') {
    problems.push(`${machine.name} cannot read its allow sets: ${answer.setsError}`);
  }
  if (answer.setsTotal !== undefined && answer.setsTotal > views.length) {
    problems.push(`${answer.setsTotal} sets wait on ${machine.name} but ${views.length} are shown: decide these first, then the others appear.`);
  }
  if (views.length === 0) {
    return { sets: [], setsError: problems.join(' ') };
  }
  const policy = await policyForStatuses(input.call, machine);
  return { sets: setRows(views, policy.current, machine, answer.now, policy.note), setsError: problems.join(' ') };
}
