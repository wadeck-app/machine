import { describeAdminActionFailed } from './adminActionFailed.js';
import { verifyAuditChain } from './audit.js';
import { verifySegment } from './auditSegments.js';
import { askAllowFlags, parseCallerAsk, type CallerAsk } from './callerAsk.js';
import { assertInputDeclaration, type InputDeclaration } from './inputDeclaration.js';
import type { Renewal } from './policy.js';
import { explainHistory } from './explainHistory.js';
import { declarationFlags } from './stdinInput.js';
import { isRecord } from './isRecord.js';

// Reader of the audit log of a machine (T-07, T-21): what the peers asked and what became of it. Pure: it takes the lines of the
// log and the answers of the current policy, and reads no file. The chain is verified first; what follows a break is shown flagged
// (`verified: false`) and never feeds the pending list. Everything shown is printable ASCII and bounded: an old or edited log
// cannot send a control sequence to a terminal or a web page.

export const DEFAULT_PENDING_LIMIT = 100;
export const DEFAULT_HISTORY_LIMIT = 50;
export const MAX_LIMIT = 1000;
const MAX_TEXT = 2048;

/**
 * Refusals of a request that the admin (or the owner) could still allow: the command is not on the list, or there is no list. `input-not-allowed` (the command IS listed,
 * its entry does not accept the stdin) is pending too, but only with a declared rule: see summarizeRequests.
 */
const PENDING_REASONS: readonly string[] = ['not-listed', 'no-policy'];

export const HISTORY_KINDS = ['run', 'refused', 'session', 'document'] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];

export interface PendingGroup {
  peer: string;
  peerName?: string;
  shell: string;
  command: string;
  count: number;
  /** Epoch seconds. */
  firstSeen: number;
  lastSeen: number;
  /** Reason of the last refusal that made or updated the group: `not-listed`, `no-policy` or `input-not-allowed`. */
  reason: string;
  /**
   * Set by the target when `command` uses command aliases (command-aliases.md section 5): the FULL line they stand for, computed from the signed table of the policy in
   * force. `command` stays as sent; the Allow of the row signs that text. Absent when the command uses no alias.
   */
  expanded?: string;
  /** Set when `command` uses an alias the policy in force does not define (or refuses): why there is no expansion, in a sentence. Read time, never stored. */
  expansionNote?: string;
  /**
   * The rule the CALLER declared for the stdin payload of its last refused request (stdin-input.md, MACH-146): the declaration only, never payload data. The Allow of the row writes it
   * into the entry, otherwise the next run ends `input-not-allowed`. Absent: the last refusal carried no payload (or an older target, which does not log it).
   */
  inputDecl?: InputDeclaration;
}

/** The entry a held request waits to have RENEWED (exhausted or expired): the `Renewal` of the refusal, with its words. Local data, shown to the owner only. */
export interface WaitingRenewal extends Renewal {
  /** `entry used 1 of 1 call(s)` or `expired at <instant>`: shown after `renew:`. */
  note: string;
}

const RENEWAL_KEYS = ['reason', 'entry', 'typed', 'own', 'maxCalls', 'expiresAt', 'used', 'note'];
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * A renewal read from an audit line, a frame or a stored file: strict and bounded, undefined when it is not one (never a partial object). The texts are
 * printable ASCII already or the whole value is refused: nothing a peer or an old log wrote reaches a terminal or a page unchecked.
 */
export function parseWaitingRenewal(raw: unknown): WaitingRenewal | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const r = Object.fromEntries(Object.entries(raw));
  if (Object.keys(r).some((k) => !RENEWAL_KEYS.includes(k))) {
    return undefined;
  }
  if ((r['reason'] !== 'expired' && r['reason'] !== 'exhausted') || typeof r['typed'] !== 'boolean' || typeof r['own'] !== 'boolean') {
    return undefined;
  }
  const printableText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max && /^[ -~]+$/.test(v);
  if (!printableText(r['entry'], MAX_TEXT) || !printableText(r['note'], 200)) {
    return undefined;
  }
  for (const key of ['maxCalls', 'expiresAt', 'used']) {
    if (r[key] !== undefined && !isCount(r[key])) {
      return undefined;
    }
  }
  return {
    reason: r['reason'],
    entry: r['entry'],
    typed: r['typed'],
    own: r['own'],
    note: r['note'],
    ...(r['maxCalls'] !== undefined ? { maxCalls: r['maxCalls'] as number } : {}),
    ...(r['expiresAt'] !== undefined ? { expiresAt: r['expiresAt'] as number } : {}),
    ...(r['used'] !== undefined ? { used: r['used'] as number } : {}),
  };
}

/** A request the target holds right now, waiting for its owner to allow or deny it (`machine run --wait`). Derived from the audit log. */
export interface WaitingRequest {
  /** The id of the request, as `machine requests --deny <id>` takes it. */
  id: string;
  peer: string;
  peerName?: string;
  shell: string;
  command: string;
  /** Set by the target when `command` uses command aliases: the FULL line they stand for (see PendingGroup.expanded). */
  expanded?: string;
  /** See PendingGroup.expansionNote. */
  expansionNote?: string;
  /** What `renewal.entry` stands for when it is written with aliases, computed at read time from the same table (not a key of the renewal: an older reader would drop the row). */
  renewalExpanded?: string;
  /** Epoch seconds. */
  since: number;
  deadline: number;
  /** Present when the request waits for the renewal of an exhausted or expired entry (not for a command that is not listed). */
  renewal?: WaitingRenewal;
  /** What the caller asked the owner for (`machine run --times/--for/--why`): the caller's wish, never a decision. Absent when it asked nothing. */
  ask?: CallerAsk;
  /** The request carries a payload for stdin (decision 114): size and SHA-256, from the audit line (never the content). */
  input?: { bytes: number; sha256: string };
  /** The rule the CALLER declared for that payload (from the audit line, validated by the target): the suggested allow command is built from it, never from the payload. */
  inputDecl?: InputDeclaration;
  /**
   * Added by the CLI of the machine that holds the request, from the memory of its daemon (never from the log): the payload escaped (T-42) for the owner to read
   * against the declared rule. Absent when the daemon does not answer or no longer holds the request.
   */
  inputPreview?: { text: string; cut: boolean };
}

export interface HistoryEntry {
  /** Epoch seconds. */
  at: number;
  kind: HistoryKind;
  /** The event name of the log (`accepted` for a run, whatever its outcome). */
  event: string;
  /** False after a break of the chain: the entry cannot be trusted. */
  verified: boolean;
  peer?: string;
  peerName?: string;
  shell?: string;
  command?: string;
  id?: string;
  reason?: string;
  /** Refusals: the closest typed entry and the rule that failed (token number and rule, never the value). LOCAL only, never sent to the caller. */
  detail?: string;
  /** Runs: the template of the typed entry that matched, as signed. */
  template?: string;
  /** Runs that used command aliases: the line that ran (the `expanded` of the audit line `accepted`, written by the target at the time) and the names used. */
  expanded?: string;
  aliases?: string[];
  /** Hold events: how a hold ended (`allowed`, `denied`, `deadline`, ...) and the owner's text of a Deny. */
  holdOutcome?: string;
  note?: string;
  /** Runs: `completed`, `failed`, or `accepted` (no completion in the log: a crash or a cut). */
  outcome?: string;
  exitCode?: number | null;
  durationMs?: number;
  timedOut?: boolean;
  truncated?: boolean;
  error?: string;
  /** `admin-action-failed` only: the one line of the failure (describeAdminActionFailed), built from the line of the log. */
  adminLine?: string;
  /**
   * Session and document entries only: the scalar fields of the line that explain it (a whitelist, HISTORY_FACT_KEYS), printable and bounded, as text. Absent when the
   * line has none and for runs and refusals (their fields are typed above). Read by `explainHistory`; an older daemon does not send it.
   */
  facts?: Record<string, string>;
}

export type RequestsChain =
  | { ok: true; entries: number }
  | { ok: false; line: number; message: string; trustedEntries: number; unverifiedEntries: number; unreadableLines: number };

export interface RequestsSummary {
  chain: RequestsChain;
  /** Requests held right now (soonest deadline first): not refused yet, the owner may still allow or deny them. */
  waiting: WaitingRequest[];
  pending: PendingGroup[];
  /** Distinct pending groups before the cap. */
  pendingTotal: number;
  /** Groups left out because the current policy allows them now. */
  allowedNow: number;
  history: HistoryEntry[];
  /** Entries that match the filter before the limit. */
  historyTotal: number;
  /** Verified entries left out because their time or shape is unusable. */
  skipped: number;
}

export interface HistoryFilter {
  /** UUID of the source machine. */
  peer?: string;
  /** Epoch seconds, inclusive. */
  since?: number;
  kinds?: readonly HistoryKind[];
  limit?: number;
}

export interface SummarizeOptions {
  /** Epoch seconds: a held request whose deadline passed is not waiting any more. */
  now: number;
  /**
   * Does the policy in force allow this command for this peer now? (false when there is no policy). `input` is given for a group refused `input-not-allowed`:
   * the answer is then true only when the policy accepts that stdin rule too.
   */
  isAllowed: (peer: string, shell: string, command: string, input?: InputDeclaration) => boolean;
  nameOf?: (uuid: string) => string | undefined;
  pendingLimit?: number;
  history?: HistoryFilter;
  /** A segment of a rotated audit log (audit-rotation.md): the seq of its first line and the hash of the entry before it. Both or none; the default is the start of the log. */
  startSeq?: number;
  startPrev?: string;
}

/** Printable ASCII, bounded: anything else becomes `?`. */
export function printable(value: string, max: number = MAX_TEXT): string {
  const text = value.length > max ? `${value.slice(0, max)}...` : value;
  return text.replace(/[^\x20-\x7e]/g, '?');
}

/** The fields of an audit line that `explainHistory` reads (never an arbitrary field: a line may carry more than a page or a terminal should show). */
export const HISTORY_FACT_KEYS: readonly string[] = ['state', 'outcome', 'cause', 'error', 'recipientName', 'kind', 'setId', 'name', 'by', 'byName', 'count', 'dropped', 'limit', 'refusals', 'holds', 'running', 'lists', 'accepted', 'refused', 'changed', 'firstProblem', 'to', 'from', 'tested', 'deny', 'closedBy', 'segments', 'entries', 'why', 'message', 'note'];
const FACT_MAX = 200;

/** The whitelisted scalar fields of a line, as bounded printable text. */
function factsOf(entry: Record<string, unknown>): Record<string, string> {
  const facts: Record<string, string> = {};
  for (const key of HISTORY_FACT_KEYS) {
    const v = entry[key];
    if (typeof v === 'string') {
      facts[key] = printable(v, FACT_MAX);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      facts[key] = String(v);
    }
  }
  return facts;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? printable(v) : undefined);
/** The names of the aliases a line lists: printable, bounded; undefined when it lists none. */
const aliasNames = (v: unknown): string[] | undefined => {
  const names = Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string').slice(0, 8).map((n) => printable(n, 32)) : [];
  return names.length > 0 ? names : undefined;
};

interface Parsed {
  entry: Record<string, unknown>;
  verified: boolean;
}

function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(line) as { entry?: unknown };
    const entry = parsed?.entry;
    return isRecord(entry) ? entry : undefined;
  } catch {
    return undefined;
  }
}

function kindOf(event: string): HistoryKind {
  if (event === 'accepted' || event === 'completed' || event === 'failed') {
    return 'run';
  }
  if (event === 'refused') {
    return 'refused';
  }
  if (event.startsWith('document')) {
    return 'document';
  }
  return 'session';
}

/** The size and hash of a held payload read from an audit line: strict, undefined when it is not exactly that. */
/** The declaration of a held line: valid or dropped (an edited line), the request is still listed. */
function parseHeldDeclaration(raw: unknown): InputDeclaration | undefined {
  if (raw === undefined) {
    return undefined;
  }
  try {
    assertInputDeclaration(raw, 'the audit log');
    return raw;
  } catch {
    return undefined;
  }
}

function parseHeldInput(raw: unknown): { bytes: number; sha256: string } | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const r = Object.fromEntries(Object.entries(raw));
  const bytes = r['bytes'];
  const sha256 = r['sha256'];
  if (Object.keys(r).length !== 2 || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0 || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
    return undefined;
  }
  return { bytes, sha256 };
}

export function summarizeRequests(lines: readonly string[], options: SummarizeOptions): RequestsSummary {
  if ((options.startSeq === undefined) !== (options.startPrev === undefined)) {
    throw new Error('summarizeRequests: startSeq and startPrev go together (the seq of the first line of the segment and the hash of the entry before it)');
  }
  const verification = options.startSeq === undefined
    ? verifyAuditChain(lines)
    : ((r) => (r.ok ? { ok: true as const, entries: r.entries, lastHash: r.lastHash } : { ok: false as const, line: r.index + 1, message: r.message }))(verifySegment(lines, { startSeq: options.startSeq, startPrev: options.startPrev as string }));
  const trusted = verification.ok ? lines.length : verification.line - 1;
  const parsed: Parsed[] = [];
  let unreadable = 0;
  lines.forEach((line, index) => {
    const entry = parseLine(line);
    if (entry === undefined) {
      // A verified line always parses: only the part after a break can be unreadable.
      unreadable += 1;
      return;
    }
    parsed.push({ entry, verified: index < trusted });
  });
  const unverified = parsed.filter((p) => !p.verified).length;
  const chain: RequestsChain = verification.ok
    ? { ok: true, entries: verification.entries }
    : { ok: false, line: verification.line, message: verification.message, trustedEntries: trusted, unverifiedEntries: unverified, unreadableLines: unreadable };

  const nameOf = (uuid: string | undefined): { peerName?: string } => {
    const name = uuid === undefined ? undefined : options.nameOf?.(uuid);
    return name === undefined ? {} : { peerName: printable(name, 100) };
  };

  const heldById = new Map<string, WaitingRequest>();
  const endedHolds = new Set<string>();
  const groups = new Map<string, PendingGroup>();
  const rows: HistoryEntry[] = [];
  const runById = new Map<string, HistoryEntry>();
  let skipped = 0;

  for (const { entry, verified } of parsed) {
    const event = str(entry['event']);
    const ts = typeof entry['ts'] === 'string' ? Date.parse(entry['ts']) : Number.NaN;
    if (event === undefined || Number.isNaN(ts)) {
      if (verified) {
        skipped += 1;
      }
      continue;
    }
    const at = Math.floor(ts / 1000);
    const kind = kindOf(event);
    const peer = str(entry['source']);
    const shell = str(entry['shell']);
    const command = str(entry['command']);
    const id = str(entry['id']);
    const reason = str(entry['reason']);

    if (verified && event === 'daemon-started') {
      // A restart ends every hold (they live in memory): what was held before it is not waiting any more.
      heldById.clear();
    }
    if (verified && event === 'held') {
      const deadline = entry['deadline'];
      if (id !== undefined && peer !== undefined && shell !== undefined && command !== undefined && typeof deadline === 'number' && Number.isFinite(deadline)) {
        const renewal = parseWaitingRenewal(entry['renewal']);
        // An ask that is not valid (an edited line) is dropped, the request is still listed: the target wrote only valid ones.
        const asked = entry['ask'] === undefined ? undefined : parseCallerAsk(entry['ask']);
        const input = parseHeldInput(entry['input']);
        const inputDecl = input === undefined ? undefined : parseHeldDeclaration(entry['inputDecl']);
        heldById.set(id, { id, peer, ...nameOf(peer), shell, command, since: at, deadline, ...(renewal !== undefined ? { renewal } : {}), ...(asked?.ok === true ? { ask: asked.ask } : {}), ...(input !== undefined ? { input } : {}), ...(inputDecl !== undefined ? { inputDecl } : {}) });
      } else {
        skipped += 1;
      }
    }
    if (verified && event === 'hold-ended' && id !== undefined) {
      endedHolds.add(id);
    }

    if (event === 'completed' || event === 'failed') {
      const row = id === undefined ? undefined : runById.get(id);
      if (row !== undefined) {
        row.outcome = event;
        if (event === 'completed') {
          if (typeof entry['exitCode'] === 'number' || entry['exitCode'] === null) {
            row.exitCode = entry['exitCode'];
          }
          if (typeof entry['durationMs'] === 'number') {
            row.durationMs = entry['durationMs'];
          }
          if (typeof entry['timedOut'] === 'boolean') {
            row.timedOut = entry['timedOut'];
          }
          if (typeof entry['truncated'] === 'boolean') {
            row.truncated = entry['truncated'];
          }
        } else {
          const error = str(entry['error']);
          if (error !== undefined) {
            row.error = error;
          }
        }
        continue;
      }
    }

    const row: HistoryEntry = {
      at,
      kind,
      event,
      verified,
      ...(peer !== undefined ? { peer, ...nameOf(peer) } : {}),
      ...(shell !== undefined ? { shell } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(id !== undefined ? { id } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(str(entry['detail']) !== undefined ? { detail: str(entry['detail']) as string } : {}),
      ...(str(entry['template']) !== undefined ? { template: str(entry['template']) as string } : {}),
      ...(event === 'accepted' && str(entry['expanded']) !== undefined ? { expanded: str(entry['expanded']) as string } : {}),
      ...(event === 'accepted' && aliasNames(entry['aliases']) !== undefined ? { aliases: aliasNames(entry['aliases']) as string[] } : {}),
    };
    if (event === 'admin-action-failed') {
      row.adminLine = describeAdminActionFailed(entry);
    } else if (kind === 'session' || kind === 'document') {
      const facts = factsOf(entry);
      if (Object.keys(facts).length > 0) {
        row.facts = facts;
      }
    }
    if (event === 'hold-ended') {
      const outcome = str(entry['outcome']);
      if (outcome !== undefined) {
        row.holdOutcome = outcome;
      }
      const note = str(entry['note']);
      if (note !== undefined) {
        row.note = note;
      }
    }
    if (event === 'accepted') {
      row.outcome = 'accepted';
      if (id !== undefined) {
        runById.set(id, row);
      }
    } else if (kind === 'run') {
      // A completion whose acceptance is not in the log (cut at the head): shown on its own.
      row.outcome = event;
      if (typeof entry['exitCode'] === 'number' || entry['exitCode'] === null) {
        row.exitCode = entry['exitCode'] as number | null;
      }
      if (typeof entry['durationMs'] === 'number') {
        row.durationMs = entry['durationMs'];
      }
      const error = str(entry['error']);
      if (error !== undefined) {
        row.error = error;
      }
    }
    rows.push(row);

    // The rule the caller declared (read like a held one: only with a payload, an invalid one is dropped); the latest refusal decides what the Allow of the row signs.
    const inputDecl = parseHeldInput(entry['input']) === undefined ? undefined : parseHeldDeclaration(entry['inputDecl']);
    // Without a declared rule an Allow has nothing to add to a listed command (never derived from the payload): no row.
    const pendingReason = reason !== undefined && (PENDING_REASONS.includes(reason) || (reason === 'input-not-allowed' && inputDecl !== undefined));
    if (verified && event === 'refused' && reason !== undefined && pendingReason && peer !== undefined && shell !== undefined && command !== undefined) {
      const key = `${peer}\u0000${shell}\u0000${command}`;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, { peer, ...nameOf(peer), shell, command, count: 1, firstSeen: at, lastSeen: at, reason, ...(inputDecl !== undefined ? { inputDecl } : {}) });
      } else {
        if (at >= group.lastSeen) {
          if (inputDecl !== undefined) {
            group.inputDecl = inputDecl;
          } else {
            delete group.inputDecl;
          }
        }
        group.count += 1;
        group.firstSeen = Math.min(group.firstSeen, at);
        group.lastSeen = Math.max(group.lastSeen, at);
        group.reason = reason;
      }
    }
  }

  let allowedNow = 0;
  const open = [...groups.values()].filter((g) => {
    if (!options.isAllowed(g.peer, g.shell, g.command, g.reason === 'input-not-allowed' ? g.inputDecl : undefined)) {
      return true;
    }
    allowedNow += 1;
    return false;
  });
  // Newest first; the sort is stable, so equal times keep the order of the log.
  open.sort((a, b) => b.lastSeen - a.lastSeen);

  const filter = options.history ?? {};
  const matching = rows.filter(
    (h) => (filter.peer === undefined || h.peer === filter.peer) && (filter.since === undefined || h.at >= filter.since) && (filter.kinds === undefined || filter.kinds.includes(h.kind)),
  );
  const limit = filter.limit ?? DEFAULT_HISTORY_LIMIT;

  const waiting = [...heldById.values()].filter((w) => !endedHolds.has(w.id) && w.deadline > options.now).sort((a, b) => a.deadline - b.deadline);

  return {
    chain,
    waiting,
    pending: open.slice(0, options.pendingLimit ?? DEFAULT_PENDING_LIMIT),
    pendingTotal: open.length,
    allowedNow,
    history: limit >= matching.length ? matching : matching.slice(matching.length - limit),
    historyTotal: matching.length,
    skipped,
  };
}

/** The command as the admin would type it after `--` (one argument). Best effort for a POSIX shell, shown as a suggestion only. */
export function shellQuote(command: string): string {
  if (/^[A-Za-z0-9_\-./:=@%+,]+$/.test(command)) {
    return command;
  }
  if (!/["$`\\]/.test(command)) {
    return `"${command}"`;
  }
  if (!command.includes("'")) {
    return `'${command}'`;
  }
  return `"${command.replace(/(["$`\\])/g, '\\$1')}"`;
}

/**
 * The command that allows a pending request: `machine admin allow <machine> ...` (mode admin, run on the admin machine) or
 * `machine policy allow ...` (mode local, run ON that machine).
 */
export function allowCommand(group: Pick<PendingGroup, 'shell' | 'command'> & { renewal?: WaitingRenewal; ask?: CallerAsk; inputDecl?: InputDeclaration }, machine: { name: string; policyMode: 'admin' | 'local' }): string {
  const { renewal } = group;
  // No flag says a field list, and a command without it would allow any JSON: no command at all. Short enough for one line of `machine requests`.
  if (group.inputDecl?.fields !== undefined) {
    return 'none: a stdin field list has no flag, sign from the Requests page or a manifest';
  }
  // A renewal replaces the entry that exists: its text (the template of a typed entry), `--renew` (the counter starts again even with the same limits)
  // and the limits it had (an expired entry cannot give its duration back: the owner writes it).
  // The ask of the caller is a SUGGESTION in the command the owner edits and runs (`--times n` / `--for d`; permanent adds nothing); it wins over the previous limits of a renewal.
  const asked = askAllowFlags(group.ask);
  const limits = asked !== '' ? asked : renewal === undefined ? '' : renewal.maxCalls !== undefined && renewal.reason === 'exhausted' ? ` --times ${renewal.maxCalls}` : ' --for <duration>';
  // The rule the CALLER declared for its payload is a SUGGESTION in the command the owner edits and runs: verbatim, never derived from the payload (D-stdin-caller-declared).
  const stdin = group.inputDecl !== undefined ? ` ${declarationFlags(group.inputDecl)}` : '';
  const tail = `${renewal === undefined ? '' : '--renew '}--shell ${group.shell}${limits}${stdin} -- ${shellQuote(renewal === undefined ? group.command : renewal.entry)}`;
  return machine.policyMode === 'local' ? `machine policy allow ${tail}` : `machine admin allow ${machine.name} ${tail}`;
}

/**
 * One line about a history entry (without its time, peer and kind): `sh "ls" -> exit 0 in 1.5 s`, `Refused: the command is not on the allowed list: sh "ls"`,
 * `The connection with laptop was closed after 11 refused messages`. The sentence of `explainHistory` (explainHistory.ts), so the page and `machine requests` say the same.
 */
export function describeHistory(h: HistoryEntry, options: { nameOf?: (uuid: string) => string | undefined } = {}): string {
  return explainHistory(h, options).text;
}

/**
 * What the owner reads for a SET of commands asked of a machine that manages its own allow list (policy mode local, MACH-161, MACH-168). `machine admin allow-set` is refused there
 * (an admin signature is not honored) and a set has no per-row command: the set is decided ON that machine with `machine policy allow-set` (one review, the LOCAL passphrase, one
 * policy signed with the local key) or refused with `machine policy deny-set`. The page cannot do it yet (P2.7, browser local signing): said. Shared by the Requests page and `machine requests`.
 */
export function localModeSetNotice(machine: string): string {
  return `${machine} manages its own allow list (policy mode local): an admin signature would be refused, so this set is decided on ${machine} itself, from the CLI (not on this page yet). Approve it there with \`machine policy allow-set <set-id> --entries <numbers> | --all-entries\` (one review, the local passphrase, one policy), or refuse it with \`machine policy deny-set <set-id>\` (no passphrase). \`machine policy delegate\` gives the whole list back to the admin.`;
}
