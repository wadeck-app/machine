import { allowCommand, DEFAULT_REFUSED_KEEP_DAYS, isOldRefusal, oldRefusalNotices, assertInputDeclaration, type CallerAsk, clockSkewProblem, explainHistory, type HistoryEntry, type InputDeclaration, isRecord, localModeSetNotice, parseCallerAsk, parseWaitingRenewal, type PendingGroup, type ReadRequestsListAnswer, type RequestsSummary, type WaitingRenewal, type WaitingRequest } from '@wadeck-app/machine-core';
import { NO_SETS, type LoadedSets, type SetRow } from './allowSets.js';
import { ageText } from './candidacies.js';
import { historyTextTitle, shortHistorySentence } from '../commons/historySentence.js';

// The Requests page (decision 73): what the peers asked THIS machine to run and what became of it. The data is the answer of the daemon
// command `requests` (the same reader as `machine requests`, machine-core summarizeRequests, over this machine's audit.log); this file only
// turns it into rows with humanized ages. Read-only. No verification code and no key anywhere in it.

/** The daemon answered something that is not the `requests` command of this version. */
export class RequestsAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestsAnswerError';
  }
}

interface RequestsAnswerLike {
  initialized: true;
  ok: true;
  self: { uuid: string; name: string };
  policyMode: 'admin' | 'local';
  adminKeyHere: boolean;
  logPresent: boolean;
  now: number;
  summary: RequestsSummary;
  problems: string[];
  /** Request notices reported by other machines (request-notices.md, phase 2); absent in an older daemon. */
  notices?: unknown;
  /** Held notices past their deadline with no end notice received (decision 100); absent in a daemon of before it. */
  expiredNotices?: unknown;
  noticesError?: unknown;
}

/**
 * A held or refused request that ANOTHER machine reported (a notice). Information, not verified live: the row is labelled with the machine that
 * REPORTED it (`machineName`, authenticated by the daemon), never with a name inside the notice. `command` is untrusted text: the page shows it as text only.
 */
export interface NoticeRow {
  /** The request id (what `machine requests --deny <id>` takes ON the machine). */
  id: string;
  /** The machine that reported it, and so the machine Allow signs for. */
  machine: string;
  machineName: string;
  peerText: string;
  peer: string;
  shell: string;
  command: string;
  commandTruncated: boolean;
  state: 'held' | 'refused';
  /** Held: seconds left at the time of this answer; null for a refused one. */
  secondsLeft: number | null;
  /** Epoch seconds, this machine's clock. */
  receivedAt: number;
  /** The request waits for the renewal of an exhausted or expired entry (the Allow replaces that entry). */
  renewal?: WaitingRenewal;
  /** What the caller asked the owner for (`machine run --times/--for/--why`): its wish, untrusted text, only pre-fills the Allow. */
  ask?: CallerAsk;
  /** The rule the caller declared for the stdin of the held request (from the notice): the Allow writes it into the entry. */
  inputDecl?: InputDeclaration;
  /**
   * What the command stands for when it uses a command alias, computed by the daemon of THIS machine at read time from the last policy it signed for the machine of the row
   * (never stored, never taken from the notice).
   */
  expanded?: string;
  /** When there is no expansion but the command uses an alias: the NOTE that says why (alias not defined there, no policy known). The Command cell shows it as a note, not after `=`. */
  expansionNote?: string;
  /** What the entry replaced by the renewal stands for (read time, same table): shown in the details of the row. */
  renewalExpanded?: string;
  /** A refused one whose last report is older than `refusedKeepDays` (decision 212): not counted, hidden by the page until asked. */
  old?: true;
}

export interface PendingRow {
  /** The last refusal is older than `refusedKeepDays` (decision 212): not counted, hidden by the page until asked. */
  old?: true;
  peerText: string;
  peer: string;
  shell: string;
  command: string;
  /** What the command runs when it uses a command alias (command-aliases.md): shown under it, the alias form stays the one an Allow signs. When the policy in force does not define the alias: the note that says so. */
  expanded?: string;
  /** The note that says why there is no expansion although the command uses an alias (not defined in the policy in force). */
  expansionNote?: string;
  /** The rule the CALLER declared for the stdin of its last refused request (MACH-146): the Allow of the row writes it into the entry (otherwise the next run ends `input-not-allowed`). */
  inputDecl?: InputDeclaration;
  countText: string;
  firstSeenText: string;
  lastSeenText: string;
  /** Epoch seconds of the last refusal, on THIS machine's clock: the unified table sorts on it and hides a request until it is asked again. */
  lastSeenAt: number;
  nextCommand: string;
  nextWhere: string;
}

/** A request a peer's `run --wait` holds right now: the owner may still allow or deny it. The page counts `secondsLeft` down by itself from the value it got at fetch time. */
export interface WaitingRow {
  /** What `machine requests --deny <id>` and the Deny button take. */
  id: string;
  peerText: string;
  peer: string;
  shell: string;
  command: string;
  /** What the command runs when it uses a command alias (command-aliases.md): shown under it, the alias form stays the one an Allow signs. When the policy in force does not define the alias: the note that says so. */
  expanded?: string;
  /** The note that says why there is no expansion although the command uses an alias (not defined in the policy in force). */
  expansionNote?: string;
  /** What the entry replaced by the renewal stands for (read time, same table): shown in the details of the row. */
  renewalExpanded?: string;
  /** Seconds until the hold ends, by the clock of the daemon that holds it (never negative). */
  secondsLeft: number;
  askedText: string;
  /** Seconds between the ask and `now` (this machine's clock): the page recomputes "asked X ago" from it every second. */
  askedSecondsAgo: number;
  /** What the Allow dialog shows next to the peer (it shows `countText` of a pending row). */
  countText: string;
  nextCommand: string;
  nextWhere: string;
  /** Present when the request waits for the renewal of an exhausted or expired entry: the Allow replaces that entry (hold-for-approval.md, "Renewal"). */
  renewal?: WaitingRenewal;
  /** What the caller asked the owner for (decision 96): its wish, untrusted text, only pre-fills the Allow. */
  ask?: CallerAsk;
  /** The rule the CALLER declared for the stdin of the held (or refused) request: the Allow writes it into the entry (otherwise the run ends `input-not-allowed`). */
  inputDecl?: InputDeclaration;
}

export interface HistoryRow {
  /** Epoch seconds of the entry: the page's Clear history compares with it. */
  at: number;
  whenText: string;
  peerText: string;
  kind: string;
  /** The sentence of the What column (explainHistory of machine-core, the wording of `machine requests` too). */
  text: string;
  unverified: boolean;
  /** Tooltip of the Kind badge: what that kind of entry is. */
  kindTitle?: string;
  /** Variant of the Kind badge. */
  kindTone?: 'default' | 'info' | 'success' | 'warning' | 'danger';
  /** Tooltip of the What cell: the raw event name, the reason and the fields of the line. */
  textTitle?: string;
}

/** Whether the Allow button of the rows is offered on this machine (decision 76), and why not. The button signs IN THE BROWSER; see AllowRequestsTable. */
export interface AllowCapability {
  available: boolean;
  /** The target of the policy: this machine. */
  machine: { uuid: string; name: string };
  /** Why it is not offered, and what to do instead; empty when it is. */
  note: string;
  /** Only when a SET cannot be approved (policy mode local, MACH-161): no admin command exists for it and a set has no per-row command, so this replaces `note` on the set card. */
  setNote?: string;
}

/** Whether this page may ask the OTHER machines for their requests (admin machine only: the request is signed with the admin key, in the browser). */
export interface RemoteCapability {
  available: boolean;
  /** Why not, and where to do it instead; empty when it is. */
  note: string;
}

export interface RequestsPage {
  machine: { uuid: string; name: string };
  policyMode: 'admin' | 'local';
  allow: AllowCapability;
  remote: RemoteCapability;
  /** The tab indicator reads this. */
  count: number;
  waiting: WaitingRow[];
  pending: PendingRow[];
  pendingTotal: number;
  /** Days after which a refusal is hidden (requests-settings.json of this machine): the page says it on its "hidden" line. */
  refusedKeepDays: number;
  /** Held and refused requests other machines reported, newest first. */
  notices: NoticeRow[];
  /** Held requests whose deadline passed without an end notice (decision 100): not live, no Allow or Deny, only Dismiss. Newest first. */
  expired: NoticeRow[];
  /** Why the notices may be incomplete (damaged store, older daemon, unexpected entries); empty when all is well. */
  noticesError: string;
  /** The sets of commands that callers asked THIS machine for (allow-set-request.md): one card each, a set grants nothing until a policy is signed. */
  sets: SetRow[];
  /** Why the sets may be missing or incomplete (older daemon, unreadable file); empty when all is well. */
  setsError: string;
  history: HistoryRow[];
  historyTotal: number;
  logPresent: boolean;
  chainOk: boolean;
  chainText: string;
  emptyMessage: string;
  remoteNote: string;
  notes: string[];
}

/** History entries the Requests page shows (newest first). */
const HISTORY_PAGE_ROWS = 10;
const ago = (at: number, now: number): string => (now - at < 5 ? 'now' : `${ageText(now - at)} ago`);
const times = (n: number): string => `${n} time${n === 1 ? '' : 's'}`;

function pendingRow(g: PendingGroup, machine: { name: string; policyMode: 'admin' | 'local' }, now: number, clockOffset = 0): PendingRow {
  return {
    peerText: g.peerName ?? g.peer.slice(0, 8),
    peer: g.peer,
    shell: g.shell,
    command: g.command,
    ...(g.expanded !== undefined ? { expanded: g.expanded } : {}),
    ...(g.expansionNote !== undefined ? { expansionNote: g.expansionNote } : {}),
    // The caller's stdin rule of its last refusal (MACH-146): the Allow of the row signs the entry with it.
    ...(g.inputDecl !== undefined ? { inputDecl: g.inputDecl } : {}),
    countText: times(g.count),
    firstSeenText: ago(g.firstSeen, now),
    lastSeenText: ago(g.lastSeen, now),
    // `clockOffset`: the times of a peer are on ITS clock; the sort and the hidden marker of the page use this machine's.
    lastSeenAt: g.lastSeen + clockOffset,
    nextCommand: allowCommand(g, machine),
    nextWhere: nextWhere(machine),
  };
}

function nextWhere(machine: { name: string; policyMode: 'admin' | 'local' }): string {
  return machine.policyMode === 'local' ? `Run it on ${machine.name}: it manages its own allow list and asks its local passphrase.` : 'Run it on the admin machine (the one that holds the admin key): it allows the command for every peer.';
}

function waitingRow(w: WaitingRequest, machine: { name: string; policyMode: 'admin' | 'local' }, daemonNow: number, now: number, clockOffset = 0): WaitingRow {
  return {
    id: w.id,
    peerText: w.peerName ?? w.peer.slice(0, 8),
    peer: w.peer,
    shell: w.shell,
    command: w.command,
    ...(w.expanded !== undefined ? { expanded: w.expanded } : {}),
    ...(w.expansionNote !== undefined ? { expansionNote: w.expansionNote } : {}),
    ...(w.renewalExpanded !== undefined ? { renewalExpanded: w.renewalExpanded } : {}),
    secondsLeft: Math.max(0, w.deadline - daemonNow),
    // `clockOffset`: the times of a peer are on ITS clock; the age is shown on this machine's clock.
    askedText: ago(w.since + clockOffset, now),
    askedSecondsAgo: Math.max(0, now - (w.since + clockOffset)),
    countText: 'waiting now',
    nextCommand: allowCommand(w, machine),
    nextWhere: nextWhere(machine),
    ...(w.renewal !== undefined ? { renewal: w.renewal } : {}),
    ...(w.ask !== undefined ? { ask: w.ask } : {}),
    ...(w.inputDecl !== undefined ? { inputDecl: w.inputDecl } : {}),
  };
}

function historyRow(h: HistoryEntry, now: number): HistoryRow {
  // The page says it in at most 10 words; the whole sentence is the first line of the tooltip of the cell.
  const explained = explainHistory(h);
  const text = shortHistorySentence(explained.text);
  const textTitle = historyTextTitle(explained.text, text, explained.title);
  return { at: h.at, whenText: ago(h.at, now), peerText: h.peerName ?? (h.peer === undefined ? '-' : h.peer.slice(0, 8)), kind: h.kind, text, unverified: !h.verified, kindTitle: explained.kindTitle, kindTone: explained.tone, ...(textTitle !== undefined ? { textTitle } : {}) };
}

function isAnswer(answer: unknown): answer is RequestsAnswerLike {
  const a = isRecord(answer) ? answer : undefined;
  return a !== undefined && a['initialized'] === true && a['ok'] === true && typeof a['summary'] === 'object' && a['summary'] !== null && Array.isArray((a['summary'] as { waiting?: unknown }).waiting) && typeof a['self'] === 'object' && a['self'] !== null;
}

type LooseNotice = { [K in keyof NoticeRow | 'peerName' | 'deadline' | 'ts']?: unknown };
const isLooseNotice = (v: unknown): v is LooseNotice => typeof v === 'object' && v !== null && !Array.isArray(v);

function noticeRow(n: unknown, now: number): NoticeRow | undefined {
  if (!isLooseNotice(n)) {
    return undefined;
  }
  const { machine, machineName, receivedAt, id, peer, peerName, shell, command, commandTruncated, state, deadline, ts } = n;
  if (typeof machine !== 'string' || typeof machineName !== 'string' || typeof id !== 'string' || typeof peer !== 'string' || typeof shell !== 'string' || typeof command !== 'string' || typeof commandTruncated !== 'boolean') {
    return undefined;
  }
  if (typeof receivedAt !== 'number' || typeof ts !== 'number' || (state !== 'held' && state !== 'refused')) {
    return undefined;
  }
  if (state === 'held' && typeof deadline !== 'number') {
    return undefined;
  }
  // A renewal that is there must be a valid one: another shape means another version, said by the count of notices not shown (never shown as a plain request).
  const renewal = n['renewal' as never] === undefined ? undefined : parseWaitingRenewal(n['renewal' as never]);
  if (n['renewal' as never] !== undefined && renewal === undefined) {
    return undefined;
  }
  // The same for the ask of the caller: a notice whose ask is not valid is not shown (counted), never shown as a request that asked nothing.
  const asked = n['ask' as never] === undefined ? undefined : parseCallerAsk(n['ask' as never]);
  if (asked !== undefined && !asked.ok) {
    return undefined;
  }
  // The stdin declaration of the caller: a notice whose declaration is not valid is not shown (counted), never shown as a request that needs no input.
  let inputDecl: InputDeclaration | undefined;
  if (n['inputDecl' as never] !== undefined) {
    try {
      assertInputDeclaration(n['inputDecl' as never], 'a notice');
      inputDecl = n['inputDecl' as never] as InputDeclaration;
    } catch {
      return undefined;
    }
  }
  // The hold length is deadline - ts (both the target's clock); the time since it arrived is on this clock: no clock of the target is compared with this one.
  const secondsLeft = state === 'held' ? Math.max(0, (deadline as number) - ts - Math.max(0, now - receivedAt)) : null;
  // Computed by the daemon of this machine, printable text or ignored: the row never shows a value it cannot read as text.
  const expanded = typeof n['expanded' as never] === 'string' ? (n['expanded' as never] as string) : undefined;
  const expansionNote = typeof n['expansionNote' as never] === 'string' ? (n['expansionNote' as never] as string) : undefined;
  const renewalExpanded = typeof n['renewalExpanded' as never] === 'string' ? (n['renewalExpanded' as never] as string) : undefined;
  return { id, machine, machineName, peerText: typeof peerName === 'string' && peerName !== '' ? peerName : peer.slice(0, 8), peer, shell, command, commandTruncated, state, secondsLeft, receivedAt, ...(renewal !== undefined ? { renewal } : {}), ...(asked?.ok === true ? { ask: asked.ask } : {}), ...(inputDecl !== undefined ? { inputDecl } : {}), ...(expanded !== undefined ? { expanded } : {}), ...(expansionNote !== undefined ? { expansionNote } : {}), ...(renewalExpanded !== undefined ? { renewalExpanded } : {}) };
}

/**
 * The number of ROWS the page lists for these notices: a held one per request id, a refused one per machine, peer, shell and command (the same command reported under many
 * request ids shows once: mergeNotices of the page). The menu number and the page must agree.
 */
export function noticeRowCount(notices: readonly NoticeRow[]): number {
  return new Set(notices.map((n) => (n.state === 'held' ? `held\u0000${n.machine}\u0000${n.id}` : `refused\u0000${n.machine}\u0000${n.peer}\u0000${n.shell}\u0000${n.command}`))).size;
}

function noticesOf(answer: RequestsAnswerLike, now: number): { notices: NoticeRow[]; expired: NoticeRow[]; noticesError: string } {
  if (answer.notices === undefined) {
    return { notices: [], expired: [], noticesError: 'the daemon does not report request notices: it is an older version, update it with `machine cli update` and restart it' };
  }
  if (!Array.isArray(answer.notices)) {
    return { notices: [], expired: [], noticesError: 'the daemon sent request notices in an unexpected shape: it is probably another version, update it with `machine cli update` and restart it' };
  }
  const rows: NoticeRow[] = [];
  let skipped = 0;
  for (const n of answer.notices) {
    const row = noticeRow(n, now);
    if (row === undefined) {
      skipped += 1;
    } else {
      rows.push(row);
    }
  }
  const expired: NoticeRow[] = [];
  const messages: string[] = [];
  // Absent: a daemon of before decision 100, which hides such notices itself. Present: the held requests past their deadline, shown as expired (no countdown, only Dismiss).
  if (answer.expiredNotices !== undefined && !Array.isArray(answer.expiredNotices)) {
    messages.push('the daemon sent the expired request notices in an unexpected shape: it is probably another version, update it with `machine cli update` and restart it');
  } else {
    for (const n of (answer.expiredNotices as unknown[] | undefined) ?? []) {
      const row = noticeRow(n, now);
      if (row === undefined) {
        skipped += 1;
      } else {
        expired.push({ ...row, secondsLeft: 0 });
      }
    }
  }
  if (typeof answer.noticesError === 'string' && answer.noticesError !== '') {
    messages.push(answer.noticesError);
  }
  if (skipped > 0) {
    messages.push(`${skipped} request notice${skipped === 1 ? ' is' : 's are'} not shown: not shaped like a notice, the daemon and the module are probably not the same version (\`machine cli update\`).`);
  }
  return { notices: rows, expired, noticesError: messages.join(' ') };
}

/** Old refusals (decision 212) are still sent, marked `old`: the page hides them until asked. */
const markOld = <T>(rows: T[], isOld: (row: T) => boolean): T[] => rows.map((r) => (isOld(r) ? { ...r, old: true as const } : r));

const markOldPending = (rows: PendingRow[], nowSeconds: number, keepDays: number): PendingRow[] => markOld(rows, (r) => isOldRefusal(r.lastSeenAt, nowSeconds, keepDays));

export function requestsPage(answer: unknown, nowSeconds: number, sets: LoadedSets = NO_SETS, keepDays: number = DEFAULT_REFUSED_KEEP_DAYS): RequestsPage {
  if (typeof answer === 'object' && answer !== null && (answer as { initialized?: unknown }).initialized === false) {
    throw new RequestsAnswerError(String((answer as { message?: unknown }).message ?? 'this machine is not initialized: run `machine setup <relay>`'));
  }
  if (!isAnswer(answer)) {
    throw new RequestsAnswerError('the daemon answered the requests command with something unexpected: it is probably an older version, update it with `machine cli update` and restart it');
  }
  const machine = { name: answer.self.name, policyMode: answer.policyMode };
  const { summary } = answer;
  const chain = summary.chain;
  const notes: string[] = [...answer.problems];
  if (summary.pendingTotal > summary.pending.length) {
    notes.push(`Showing ${summary.pending.length} of ${summary.pendingTotal} pending requests (the newest).`);
  }
  if (summary.historyTotal > HISTORY_PAGE_ROWS) {
    notes.push(`Showing the ${HISTORY_PAGE_ROWS} newest of ${summary.historyTotal} entries; the whole history is on the Activity page and in \`machine log\`.`);
  }
  if (summary.skipped > 0) {
    notes.push(`${summary.skipped} verified entr${summary.skipped === 1 ? 'y has' : 'ies have'} no usable time or event name and ${summary.skipped === 1 ? 'is' : 'are'} not shown.`);
  }
  // Every machine may ask the others (D-requests-peek): without the admin key it is the unsigned peek, and the peer says why when it refuses (not a recipient: the fix).
  const remote: RemoteCapability = { available: true, note: '' };
  let allowNote = '';
  if (answer.policyMode === 'local') {
    allowNote = `${answer.self.name} manages its own allow list (policy mode local): an admin signature would be refused. Run the command shown in each row on ${answer.self.name} (\`machine policy allow\`, it asks the local passphrase).`;
  } else if (!answer.adminKeyHere) {
    allowNote = 'Only the admin machine can allow a command: it holds the admin key. Run the command shown in each row there (`machine admin allow`).';
  }
  const noticeParts = noticesOf(answer, nowSeconds);
  noticeParts.notices = markOld(noticeParts.notices, oldRefusalNotices(noticeParts.notices, nowSeconds, keepDays).isOld);
  const pending = markOldPending(summary.pending.map((g) => pendingRow(g, machine, nowSeconds)), nowSeconds, keepDays);
  return {
    machine: answer.self,
    policyMode: answer.policyMode,
    allow: { available: allowNote === '', machine: answer.self, note: allowNote, ...(answer.policyMode === 'local' ? { setNote: localModeSetNotice(answer.self.name) } : {}) },
    remote,
    // The menu number: what waits for the owner on this page. A live notice (a request held on another machine, reported here) is one of them; expired ones only offer Dismiss.
    count: summary.waiting.length + pending.filter((p) => p.old !== true).length + noticeRowCount(noticeParts.notices.filter((n) => n.old !== true)) + sets.sets.length,
    waiting: summary.waiting.map((w) => waitingRow(w, machine, answer.now, nowSeconds)),
    pending,
    pendingTotal: summary.pendingTotal,
    refusedKeepDays: keepDays,
    ...noticeParts,
    sets: sets.sets,
    setsError: sets.setsError,
    // The daemon answers oldest first: the page shows the HISTORY_PAGE_ROWS newest, newest first (the full log is `machine log` and the Activity page).
    history: summary.history.slice(-HISTORY_PAGE_ROWS).reverse().map((h) => historyRow(h, nowSeconds)),
    historyTotal: summary.historyTotal,
    logPresent: answer.logPresent,
    chainOk: chain.ok,
    chainText: chain.ok
      ? ''
      : `The audit log is broken at line ${chain.line}: ${chain.message}. The ${chain.trustedEntries} entries before it are verified; ${chain.unverifiedEntries} after it are shown as unverified and never listed as pending${chain.unreadableLines > 0 ? `; ${chain.unreadableLines} line(s) cannot be read at all` : ''}. Keep a copy of the file for the investigation, then move it away to start a new log (the daemon refuses to start on a broken log).`,
    emptyMessage: answer.logPresent ? 'Nothing is waiting.' : 'No audit log yet: no request ever reached this machine',
    remoteNote: remote.note,
    notes,
  };
}

/** Why a peer is listed from what is kept here: `asleep` only when the cause says a wake was tried and got no answer, else `unreachable` (the cause is never guessed). */
export interface OfflineInfo {
  kind: 'unreachable' | 'asleep';
  /** The message of the failed read, as the daemon gave it. */
  message: string;
  /** Epoch seconds, this machine's clock: the last good read of the peer. Absent: never read. */
  cacheAt?: number;
}

export interface RemoteRequestsPage {
  machine: { uuid: string; name: string };
  policyMode: 'admin' | 'local';
  /** Allow from THIS (admin) machine: a signed policy goes to the peer through the relay inbox. Not in mode local: the peer signs its own list. */
  allow: AllowCapability;
  /** The tab indicator and the counts read this. */
  count: number;
  /** The sets of commands that callers asked this peer for, with the statuses computed on THIS machine against the policy it signed for the peer. */
  sets: SetRow[];
  setsError: string;
  /** Held requests (`run --wait`): the seconds left are the peer's own, at the time of its answer. */
  waiting: WaitingRow[];
  /** What to do to Deny one: there is no Deny button for a request held on another machine (it needs a frame the peers do not have yet). */
  denyNote: string;
  pending: PendingRow[];
  pendingTotal: number;
  chainOk: boolean;
  chainText: string;
  notes: string[];
  /** Set when the peer did not answer and this page is what is kept here about it (MACH-250): the failure, and when the last good read was. */
  offline?: OfflineInfo;
}

/** The answer of a peer to `requests-list`, as rows. The ages use the clock of THIS machine; the seconds left of a held request use the clock of the peer. */
export function remoteRequestsPage(answer: ReadRequestsListAnswer, nowSeconds: number, sets: LoadedSets = NO_SETS, keepDays: number = DEFAULT_REFUSED_KEEP_DAYS): RemoteRequestsPage {
  const machine = { name: answer.machine.name, policyMode: answer.policyMode };
  const notes: string[] = [];
  if (answer.truncated || answer.pendingTotal > answer.pending.length) {
    notes.push(`Showing ${answer.pending.length} of ${answer.pendingTotal} pending requests (the newest).`);
  }
  const skew = answer.now - nowSeconds;
  // Above 30 s (decision 88): say which clock is off, by how much, and the fix. The ages use this machine's clock.
  const clockProblem = clockSkewProblem(machine.name, answer.now, nowSeconds);
  if (clockProblem !== undefined) {
    notes.push(`${clockProblem}.`);
  }
  const allowNote = answer.policyMode === 'local' ? `${machine.name} manages its own allow list (policy mode local): an admin signature would be refused. Run the command shown in each row on ${machine.name} (\`machine policy allow\`, it asks the local passphrase).` : '';
  const pending = markOldPending(answer.pending.map((g) => pendingRow(g, machine, nowSeconds, -skew)), nowSeconds, keepDays);
  return {
    machine: answer.machine,
    policyMode: answer.policyMode,
    allow: { available: allowNote === '', machine: answer.machine, note: allowNote, ...(answer.policyMode === 'local' ? { setNote: localModeSetNotice(machine.name) } : {}) },
    count: answer.waiting.length + pending.filter((p) => p.old !== true).length + sets.sets.length,
    sets: sets.sets,
    setsError: sets.setsError,
    waiting: answer.waiting.map((w) => waitingRow(w, machine, answer.now, nowSeconds, -skew)),
    denyNote: `To deny a held request of ${machine.name} from this machine use the Deny button, or run \`machine requests ${machine.name} --deny <id>\` (this machine must be one of its notice recipients: \`machine admin notify-to\`).`,
    pending,
    pendingTotal: answer.pendingTotal,
    chainOk: answer.chain.ok,
    chainText: answer.chain.ok ? '' : `The audit log of ${machine.name} is broken at line ${answer.chain.line}: what follows is not listed. Keep a copy of it on that machine for the investigation.`,
    notes,
  };
}
