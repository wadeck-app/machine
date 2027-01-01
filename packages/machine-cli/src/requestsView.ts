import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { authorize, declarationCoverProblem, type InputDeclaration, expiredNotices as expiredNoticesOf, hasAliasMarker, isUuid, readExpansion, readRenewalExpansion, resolveMachineRef, summarizeRequests, visibleNotices, type HistoryKind, type CommandAlias, type PolicyBody, type PolicyMode, type ReadNotice, type RequestsSummary, type StoredNotice, getErrorMessage } from '@wadeck-app/machine-core';
import { readPolicyRecord } from './adminAllow.js';
import { adminKeyFile, adminPinFile, readAdminPin } from './admin.js';
import { readNoticeRecipients } from './noticeRecipientsStore.js';
import type { RequestsListDeps } from './peerService.js';
import { NotInitializedError } from './errors.js';
import { makeNoticeRecipients } from './noticeWiring.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { readNotices } from './noticesStore.js';
import { networkAliasMap } from './aliasesStore.js';
import { auditLayout, listArchives, parseEdge, readLines } from './auditStore.js';

// `machine requests` and the Requests page of the module: the audit log of THIS machine, read and summarized (the reader is
// machine-core's summarizeRequests). Read-only: nothing is written, no daemon is needed, nothing is sent to a peer.

export const auditLogFile = (configDir: string): string => join(configDir, 'audit.log');

/** ROT-9: `machine requests` and the Requests page read the newest segments until the entries span this many days. */
export const REQUESTS_WINDOW_DAYS = 30;

/**
 * The lines the Requests view works on, oldest first: the active segment, then the archives newest first until one starts at least REQUESTS_WINDOW_DAYS
 * days before `now` (a hold or a refusal group that straddles a boundary is inside the window), or every archive with `all`. `start` is the seq and the
 * `prev` of the first line read when the log is cut into segments: the chain is verified from there, over exactly what was read. The junction between the
 * first segment read and the one before it is not checked here (`machine audit verify` does).
 */
function readRequestsLines(file: string, now: number, all: boolean): { lines: string[]; start?: { seq: number; prev: string }; coverage?: NonNullable<RequestsView['coverage']> } {
  const active = existsSync(file) ? readLines(file) : [];
  const { archives } = listArchives(auditLayout(file));
  if (archives.length === 0) {
    return { lines: active };
  }
  const cutoffMs = (now - REQUESTS_WINDOW_DAYS * 86_400) * 1000;
  let lines = active;
  let read = existsSync(file) ? 1 : 0;
  let from: string | null = null;
  for (let i = archives.length - 1; i >= 0; i--) {
    const archive = archives[i];
    if (archive === undefined) {
      break;
    }
    const segment = readLines(archive.path);
    lines = [...segment, ...lines];
    read += 1;
    const ts = parseEdge(segment[0])?.ts;
    from = ts ?? from;
    const firstMs = ts === undefined ? Number.NaN : Date.parse(ts);
    if (!all && !Number.isNaN(firstMs) && firstMs <= cutoffMs) {
      break;
    }
  }
  let start: { seq: number; prev: string } | undefined;
  try {
    const p = JSON.parse(lines[0] ?? '') as { seq?: unknown; prev?: unknown };
    if (typeof p.seq === 'number' && typeof p.prev === 'string') {
      start = { seq: p.seq, prev: p.prev };
    }
  } catch {
    start = undefined;
  }
  return {
    lines,
    ...(start !== undefined ? { start } : {}),
    coverage: { segmentsRead: read, segmentsTotal: archives.length + (existsSync(file) ? 1 : 0), windowDays: all ? null : REQUESTS_WINDOW_DAYS, from },
  };
}

export interface RequestsQuery {
  /** Machine reference (name, alias, uuid or unique prefix) whose history is wanted. */
  peer?: string;
  /** Epoch seconds. */
  since?: number;
  kinds?: HistoryKind[];
  limit?: number;
  pendingLimit?: number;
  /** Read every retained segment of a rotated audit log instead of the last REQUESTS_WINDOW_DAYS days (`machine requests --all-segments`). */
  allSegments?: boolean;
}

export interface RequestsView {
  initialized: true;
  ok: true;
  self: { uuid: string; name: string };
  policyMode: PolicyMode;
  /** The admin key of this network is on this machine (its file exists): `machine admin allow` can be run here. */
  adminKeyHere: boolean;
  logFile: string;
  /** False: no request ever reached this machine (the log is created by the first one). */
  logPresent: boolean;
  /** Epoch seconds of the answer, so that a reader humanizes ages against the same clock. */
  now: number;
  summary: RequestsSummary;
  /** Set when the audit log is cut into segments: how many were read. A refusal older than the window is not listed (`--all-segments` reads them all). */
  coverage?: { segmentsRead: number; segmentsTotal: number; windowDays: number | null; from: string | null };
  /** Requests held or refused on OTHER machines, as they reported them (request-notices.md): visible ones, newest first. Not verified live. */
  notices: ReadNotice[];
  /** Held notices past their deadline with no end notice received, newest first (decision 100): not live; the Requests page shows them as expired, to dismiss. */
  expiredNotices: ReadNotice[];
  /** Set when notices.json cannot be read (then `notices` is empty): the message names the file and the fix. */
  noticesError?: string;
  /** What was left out of the network and why (as `machine status`): a missing policy or name here explains a surprise. */
  problems: string[];
}

export type RequestsAnswer = { initialized: false; message: string } | { initialized: true; ok: false; message: string } | RequestsView;

/**
 * Is the command on the list that applies to this peer (its own list, else the defaults)? A listed command that is expired or exhausted
 * counts as listed: renewing it is not a new request. No policy: nothing is listed.
 * With `input` (the stdin rule of a caller refused `input-not-allowed`), an exact entry that matches must also cover it. A typed entry stays "listed": it is matched
 * before the exact entry an Allow would add, so that Allow could not fix the refusal.
 */
export function isListed(policy: PolicyBody | undefined, peer: string, shell: string, command: string, now: number, mode: PolicyMode, input?: InputDeclaration): boolean {
  if (policy === undefined) {
    return false;
  }
  // Runs on the target: the platform decides the reserved device names, exactly as when the command arrives.
  const decision = authorize(policy, peer, { shell: shell as never, command }, now, () => 0, mode, undefined, process.platform === 'win32' ? 'windows' : 'posix');
  if (input !== undefined && decision.allowed && decision.template === undefined) {
    return decision.entry.input !== undefined && declarationCoverProblem(decision.entry.input, input) === undefined;
  }
  // An alias that is unknown or malformed is never "listed": nothing can be allowed for it until the alias is defined (the refusal says how).
  return decision.allowed || (decision.reason !== 'not-listed' && decision.reason !== 'invalid-request' && decision.reason !== 'unknown-alias' && decision.reason !== 'invalid-alias');
}

const notDefinedHere = (name: string): string => `<@${name}> is not defined in the policy in force`;

/**
 * The rows that use a command alias carry the line it stands for (command-aliases.md section 5), computed HERE on the target from the signed table of the policy in force:
 * the command stays as sent. A row without alias gets nothing; a row whose alias the policy does not define (removed since, or never there) gets the note that says so,
 * never a silent row. The entry a renewal replaces is expanded with the same table (`renewalExpanded`, a key of the row, not of the renewal).
 */
export function withExpansions(summary: RequestsSummary, aliases: readonly CommandAlias[] | undefined): RequestsSummary {
  const expand = <T extends { command: string; renewal?: { entry: string } }>(row: T): T => {
    const reading = readExpansion(row.command, aliases, notDefinedHere);
    const renewal = row.renewal === undefined ? undefined : readRenewalExpansion(row.renewal.entry, aliases, notDefinedHere);
    return { ...row, ...reading, ...(renewal !== undefined ? { renewalExpanded: renewal } : {}) };
  };
  return { ...summary, pending: summary.pending.map(expand), waiting: summary.waiting.map(expand) };
}

/**
 * The notices of OTHER machines with what their aliases stand for, computed NOW (design 2026-12-20): from the last policy THIS machine signed for the machine that reported
 * the notice (the base of `machine admin allow`). Never stored and never read from the frame: what a target asserts about an expansion is not verified. Without such a
 * policy, or without the alias in it, the notice says so and where to look (`machine requests <machine>`, the machine itself knows).
 */
export function expandNotices(configDir: string, notices: StoredNotice[], self: { uuid: string }, ownPolicy: PolicyBody | undefined): ReadNotice[] {
  const tables = new Map<string, { table: readonly CommandAlias[] | undefined; undefinedText: (name: string) => string }>();
  const tableOf = (n: StoredNotice): { table: readonly CommandAlias[] | undefined; undefinedText: (name: string) => string } => {
    const known = tables.get(n.machine);
    if (known !== undefined) {
      return known;
    }
    const where = `see machine requests ${n.machineName}`;
    const nothing = (why: string) => ({ table: undefined, undefinedText: (name: string) => `<@${name}> cannot be expanded here: ${why}: ${where}` });
    let found: { table: readonly CommandAlias[] | undefined; undefinedText: (name: string) => string };
    if (n.machine === self.uuid) {
      found = { table: ownPolicy?.aliases, undefinedText: notDefinedHere };
    } else if (!existsSync(adminPinFile(configDir))) {
      found = nothing(`this machine holds no admin key, so no policy signed for ${n.machineName}`);
    } else {
      try {
        const body = readPolicyRecord(configDir, n.machine, readAdminPin(configDir).adminPublicKey)?.body;
        found = body === undefined ? nothing(`no policy signed for ${n.machineName} is stored on this machine`) : { table: body.aliases, undefinedText: (name) => `<@${name}> is not defined in the last policy signed for ${n.machineName} (v${body.version}): ${where}` };
      } catch (e) {
        found = nothing((e as Error).message);
      }
    }
    tables.set(n.machine, found);
    return found;
  };
  return notices.map((n) => {
    if (!hasAliasMarker(n.command) && (n.renewal === undefined || !hasAliasMarker(n.renewal.entry))) {
      return n;
    }
    const { table, undefinedText } = tableOf(n);
    const renewal = n.renewal === undefined ? undefined : readRenewalExpansion(n.renewal.entry, table, undefinedText);
    return { ...n, ...readExpansion(n.command, table, undefinedText), ...(renewal !== undefined ? { renewalExpanded: renewal } : {}) };
  });
}

export function requestsAnswer(configDir: string, query: RequestsQuery, now: number): RequestsAnswer {
  let self;
  try {
    self = readMachine(configDir);
  } catch (e) {
    if (e instanceof NotInitializedError) {
      return { initialized: false, message: getErrorMessage(e) };
    }
    throw e;
  }
  const network = loadNetwork(configDir, now);
  const machines = network.directory.machines();
  const names = new Map(machines.map((m) => [m.uuid, m.name]));

  let peer: string | undefined;
  if (query.peer !== undefined) {
    const resolved = resolveMachineRef(query.peer, [{ uuid: self.uuid, name: self.name }, ...machines], networkAliasMap(configDir));
    if (resolved.ok) {
      peer = resolved.uuid;
    }
    // A machine that is not trusted any more (revoked, removed) still has entries in the log: its full uuid is accepted.
    else if (isUuid(query.peer.toLowerCase())) {
      peer = query.peer.toLowerCase();
    } else {
      return { initialized: true, ok: false, message: `${resolved.message}; \`machine list\` shows the machines this machine knows (a machine that is no longer trusted can be given by its full uuid)` };
    }
  }

  const file = auditLogFile(configDir);
  const logPresent = existsSync(file);
  const read = readRequestsLines(file, now, query.allSegments === true);
  const lines = read.lines;

  const summarized = summarizeRequests(lines, {
    now,
    ...(read.start !== undefined ? { startSeq: read.start.seq, startPrev: read.start.prev } : {}),
    isAllowed: (source, shell, command, input) => isListed(network.policy, source, shell, command, now, network.policyMode, input),
    nameOf: (uuid) => names.get(uuid),
    ...(query.pendingLimit !== undefined ? { pendingLimit: query.pendingLimit } : {}),
    history: {
      ...(peer !== undefined ? { peer } : {}),
      ...(query.since !== undefined ? { since: query.since } : {}),
      ...(query.kinds !== undefined ? { kinds: query.kinds } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
    },
  });
  const summary = withExpansions(summarized, network.policy?.aliases);
  let notices: ReadNotice[] = [];
  let expiredNotices: ReadNotice[] = [];
  let noticesError: string | undefined;
  try {
    const stored = readNotices(configDir);
    notices = expandNotices(configDir, visibleNotices(stored, now), self, network.policy);
    expiredNotices = expandNotices(configDir, expiredNoticesOf(stored, now), self, network.policy);
  } catch (e) {
    // A damaged file never breaks the listing of this machine: reported with its fix, the rest is shown.
    noticesError = (e as Error).message;
  }
  return {
    initialized: true,
    ok: true,
    self: { uuid: self.uuid, name: self.name },
    policyMode: network.policyMode,
    adminKeyHere: existsSync(adminKeyFile(configDir)),
    logFile: file,
    logPresent,
    now,
    summary,
    ...(read.coverage !== undefined ? { coverage: read.coverage } : {}),
    notices,
    expiredNotices,
    ...(noticesError !== undefined ? { noticesError } : {}),
    problems: network.problems,
  };
}

/** The serial of the notice-recipients list stored here; null when there is none, no admin key to check it against, or the file cannot be used (said in the log). */
function heldListSerial(configDir: string, log: (line: string) => void): number | null {
  try {
    if (!existsSync(adminPinFile(configDir))) {
      return null;
    }
    return readNoticeRecipients(configDir, readAdminPin(configDir).adminPublicKey)?.body.serial ?? null;
  } catch (e) {
    log(`requests-list: the notice-recipients list is not told to the admin: ${(e as Error).message}`);
    return null;
  }
}

/** The two readers the peer service needs for `requests-list` (decision 74): the pinned admin key and the pending groups of this machine's log. */
export function makeRequestsListDeps(configDir: string, now: () => number, log: (line: string) => void): RequestsListDeps {
  return {
    // Who may read with the unsigned `requests-peek` (D-requests-peek): the machines of the admin-signed notice-recipients list. A damaged list or pin throws with its fix.
    recipients: makeNoticeRecipients(configDir),
    adminPublicKey: () => {
      try {
        return readAdminPin(configDir).adminPublicKey;
      } catch (e) {
        // Nobody may list the requests of a machine that does not know its admin: said in the daemon log, answered as `no-admin`.
        log(`requests-list: ${(e as Error).message}`);
        return undefined;
      }
    },
    list: (limit) => {
      const answer = requestsAnswer(configDir, { pendingLimit: limit }, now());
      if (!answer.initialized || !answer.ok) {
        throw new Error(`cannot list the requests: ${answer.message}`);
      }
      const { summary } = answer;
      return {
        machine: answer.self,
        policyMode: answer.policyMode,
        chain: summary.chain.ok ? { ok: true } : { ok: false, line: summary.chain.line },
        pendingTotal: summary.pendingTotal,
        allowedNow: summary.allowedNow,
        waiting: summary.waiting,
        pending: summary.pending,
        // The admin machine learns who holds its list from this (request-notices.md): null when this machine holds none or cannot read it.
        noticeRecipientsSerial: heldListSerial(configDir, log),
      };
    },
  };
}
