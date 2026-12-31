import { problemLine } from './problemLine.js';
import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { DEFAULT_HISTORY_LIMIT, DEFAULT_PENDING_LIMIT, HISTORY_KINDS, MAX_LIMIT, REQUESTS_LIST_MAX_SETS, layoutHistory, layoutRequests, layoutSignedHere, openSetViews, parseSetView, shellQuote, oldRefusalNotices, splitOldRefusals, type AdminSetView, type HistoryKind, type PolicyMode, type RequestsSummary, type StoredNotice, type WaitingRequest } from '@wadeck-app/machine-core';
import { clockText, relativeText } from './humanTime.js';
import { allowSetsLines } from './cliRequestsRemote.js';
import { readAdminPin } from './admin.js';
import { signedHereRows } from './signedHere.js';
import { readAllowSets } from './allowSetsStore.js';
import { readRequestsSettings } from './requestsSettings.js';
import { loadNetwork } from './network.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { arityProblem, problem, usageFail } from './usageFail.js';
import { denyRemoteCommand } from './denyRemote.js';
import { requestsAnswer, type RequestsQuery } from './requestsView.js';
import { makeCommands } from './commands.js';
import { appVersion } from './version.js';

// `machine requests`: what the peers asked THIS machine to run and what became of it, read from its own audit log (read-only,
// no daemon, nothing sent). The pending list is the requests refused because the command is not allowed (decision 73).

export { shellQuote };

const SINCE_FORMS = 'a duration (30m, 2h, 3d) or a local date (2026-11-20 or "2026-11-20 21:30")';

/** `--since`: a duration back from now, or a local date and time. Epoch seconds. */
export function parseSince(text: string, nowSeconds: number): number {
  const duration = /^(\d{1,6})([mhd])$/.exec(text);
  if (duration !== null) {
    const n = Number(duration[1]);
    if (n === 0) {
      throw new Error(`--since ${text}: the duration must be at least 1 (${SINCE_FORMS})`);
    }
    return nowSeconds - n * ({ m: 60, h: 3600, d: 86_400 }[duration[2] as 'm' | 'h' | 'd']);
  }
  const date = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(text);
  if (date !== null) {
    const [, y, mo, d, h = '0', mi = '0'] = date;
    const parsed = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), 0);
    if (!Number.isNaN(parsed.getTime()) && parsed.getMonth() === Number(mo) - 1) {
      return Math.floor(parsed.getTime() / 1000);
    }
  }
  throw new Error(`--since ${JSON.stringify(text)} is not understood: use ${SINCE_FORMS}`);
}

const ago = (at: number, now: number): string => `${clockText(at, now)} (${relativeText(at, now)})`;

export interface PendingText {
  machine: { name: string; policyMode: PolicyMode };
  /** Admin mode only: the admin key is on the machine that prints this (otherwise the command runs on the admin machine). */
  adminKeyHere: boolean;
  summary: Pick<RequestsSummary, 'pending' | 'pendingTotal' | 'allowedNow'> & { waiting?: WaitingRequest[] };
  logPresent: boolean;
  now: number;
  /** `this machine` for the local view, else the machine that holds the requests (the admin machine asked it). */
  where: string;
  /** `--full`: the whole command, wrapped, and the exact allow command of every row. */
  full?: boolean;
  /** What this listing does not cover (the local view: this machine only). */
  extraNote?: string;
  /** The local view: requests other machines reported (request-notices.md). */
  notices?: StoredNotice[];
  /** Old refusals already taken out of `summary` and `notices` (decision 212). */
  oldHidden?: { count: number; keepDays: number };
}

/** The listing of one machine (machine-core layoutRequests): header, WAITING, REFUSED, Notes. The same for `machine requests`, `<machine>` and `--all`. */
export function pendingText(v: PendingText): string[] {
  const local = v.where === 'this machine';
  return layoutRequests({
    machine: v.machine,
    remote: !local,
    adminKeyHere: v.adminKeyHere,
    now: v.now,
    waiting: v.summary.waiting ?? [],
    pending: v.summary.pending,
    pendingTotal: v.summary.pendingTotal,
    allowedNow: v.summary.allowedNow,
    logPresent: v.logPresent,
    full: v.full === true,
    ...(v.extraNote !== undefined ? { extraNote: v.extraNote } : {}),
    ...(v.notices !== undefined ? { notices: v.notices } : {}),
    ...(v.oldHidden !== undefined ? { oldHidden: v.oldHidden } : {}),
    age: relativeText,
    // Known for this machine only: a peer does not tell, the note then covers both.
    ...(local ? { targetPlatform: process.platform === 'win32' ? ('windows' as const) : ('posix' as const) } : {}),
  });
}

function parseLimit(text: string | undefined, flag: string): number | undefined {
  if (text === undefined) {
    return undefined;
  }
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < 1 || n > MAX_LIMIT) {
    throw new Error(`${flag} must be a whole number from 1 to ${MAX_LIMIT}, got "${text}"`);
  }
  return n;
}

function parseKinds(text: string | undefined): HistoryKind[] | undefined {
  if (text === undefined) {
    return undefined;
  }
  const kinds = text.split(',').map((k) => k.trim());
  const bad = kinds.find((k) => !(HISTORY_KINDS as readonly string[]).includes(k));
  if (bad !== undefined) {
    throw new Error(`--event "${bad}" is not an event kind: use ${HISTORY_KINDS.join(', ')} (comma-separated for several)`);
  }
  return kinds as HistoryKind[];
}

export async function runRequests(ctx: CommandContext): Promise<number> {
  const { args, rest, io, configDir, fail, emit } = ctx;
  const nowSeconds = Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  if (args.deny !== undefined) {
    return await runDeny(ctx, args.deny, args.reason);
  }
  const detail = 'usage: machine requests [--limit <n>] [--include-old] | machine requests --history [--peer <machine>] [--since <30m|2h|3d|date>] [--event refused|run|session|document] [--limit <n>] [--json]';
  if (rest.length > 0) {
    return usageFail(ctx, arityProblem('requests', '', undefined, rest[0], detail));
  }
  if (args.history !== true) {
    const stray = args.since !== undefined ? '--since' : args.event !== undefined ? '--event' : args.peer !== undefined ? '--peer' : undefined;
    if (stray !== undefined) {
      return usageFail(ctx, problem(`${stray} only applies to \`machine requests --history\`.`, `machine requests --history ${stray} ${stray === '--since' ? args.since : stray === '--event' ? args.event : args.peer}`, detail));
    }
  } else if (args.includeOld === true) {
    return usageFail(ctx, problem('--include-old only applies to the list of requests: the history always shows everything.', 'machine requests --history', detail));
  }
  let keepDays: number | undefined;
  if (args.history !== true) {
    try {
      keepDays = readRequestsSettings(configDir).refusedKeepDays;
    } catch (e) {
      return fail((e as Error).message);
    }
  }
  let query: RequestsQuery;
  try {
    const limit = parseLimit(args.limit, '--limit');
    const kinds = parseKinds(args.event);
    query = {
      ...(args.history === true ? { ...(limit !== undefined ? { limit } : {}), ...(args.peer !== undefined ? { peer: args.peer } : {}), ...(args.since !== undefined ? { since: parseSince(args.since, nowSeconds) } : {}), ...(kinds !== undefined ? { kinds } : {}) } : { ...(limit !== undefined ? { pendingLimit: limit } : {}) }),
      ...(args.allSegments === true ? { allSegments: true } : {}),
    };
  } catch (e) {
    return usageFail(ctx, problem(`${(e as Error).message}.`, 'machine help requests', detail));
  }

  const answer = requestsAnswer(configDir, query, nowSeconds);
  if (!answer.initialized) {
    return fail(answer.message);
  }
  if (!answer.ok) {
    return fail(answer.message, EXIT.reference);
  }

  const { summary } = answer;
  // The payload of a held request lives in the memory of the daemon only (decision 114): asked of the daemon that holds it, never read from the log. Without a daemon (or when it
  // does not answer) the rows keep the size and the hash from the log, and say where the payload is.
  if (args.history !== true && summary.waiting.some((w) => w.input !== undefined)) {
    try {
      const client = createDaemonClient({ configDir, commands: makeCommands(configDir, appVersion) });
      const held = (await client.send('heldInputs', {})) as { inputs?: Record<string, { text: string; cut: boolean }> };
      summary.waiting = summary.waiting.map((w) => (held.inputs?.[w.id] !== undefined ? { ...w, inputPreview: held.inputs[w.id] as NonNullable<typeof w.inputPreview> } : w));
    } catch (e) {
      io.stderr(`[warn] the payload of a held request could not be read from the daemon (${(e as Error).message}): only its size and hash are shown\n`);
    }
  }
  if (!summary.chain.ok) {
    io.stderr(`[warn] audit log is broken at line ${summary.chain.line}: ${summary.chain.message}. The ${summary.chain.trustedEntries} entries before it are verified; ${summary.chain.unverifiedEntries} after it are shown as [UNVERIFIED] and never listed as pending${summary.chain.unreadableLines > 0 ? `; ${summary.chain.unreadableLines} line(s) cannot be read at all` : ''}. Keep a copy of ${answer.logFile} for the investigation, then move it away to start a new log (the daemon refuses to start on a broken log)\n`);
  }
  if (summary.skipped > 0) {
    io.stderr(`[warn] ${summary.skipped} verified entr${summary.skipped === 1 ? 'y has' : 'ies have'} no usable time or event name and ${summary.skipped === 1 ? 'is' : 'are'} not shown\n`);
  }
  // ROT-9: a rotated audit log is read over the last 30 days only; what was left out is said, never silent.
  if (answer.coverage !== undefined && answer.coverage.segmentsRead < answer.coverage.segmentsTotal) {
    io.stderr(`[info] the audit log is cut into ${answer.coverage.segmentsTotal} segments: this view covers the last ${answer.coverage.windowDays ?? 30} days (${answer.coverage.segmentsRead} of ${answer.coverage.segmentsTotal} segments); older refusals: machine requests --all-segments --include-old\n`);
  }
  for (const p of answer.problems) io.stderr(`${problemLine(p)}\n`);
  if (answer.noticesError !== undefined) {
    io.stderr(`[warn] ${answer.noticesError}\n`);
  }

  const limitation = answer.adminKeyHere
    ? 'this machine only: `machine requests <machine>` or `--all` asks the peers (admin passphrase)'
    : 'this machine only: the admin machine lists the others with `machine requests <machine>`';
  if (keepDays !== undefined) {
    // Old refusals leave the list, the counts and the JSON (decision 212); `--include-old` keeps them.
    let oldHidden: { count: number; keepDays: number } | undefined;
    let notices = answer.notices;
    if (args.includeOld !== true) {
      const split = splitOldRefusals(summary, nowSeconds, keepDays);
      const oldNotices = oldRefusalNotices(notices, nowSeconds, keepDays);
      summary.pending = split.pending;
      summary.pendingTotal = split.pendingTotal;
      notices = notices.filter((n) => !oldNotices.isOld(n));
      const count = split.hidden + oldNotices.hidden;
      oldHidden = count > 0 ? { count, keepDays } : undefined;
    }
    // The sets other machines asked THIS machine for (allow-set-request.md): read from allow-sets.json, listed so that the owner who sits here can decide them.
    const sets = localSets(ctx, nowSeconds);
    const setsText = sets === undefined ? [] : allowSetsLines(ctx, answer.self.name, loadNetwork(configDir, nowSeconds).policy, sets.views, sets.total, nowSeconds, answer.policyMode);
    // What this machine signed for the others (admin machine only), in the words of the page: Signed, Not delivered: <cause>, Installed.
    const signed = answer.adminKeyHere ? signedHere(ctx, nowSeconds) : [];
    emit({ ...answer, notices, ...(oldHidden === undefined ? {} : { oldRefusalsHidden: oldHidden }), ...(sets === undefined || sets.views.length === 0 ? {} : { sets: sets.views, setsTotal: sets.total }), ...(signed.length === 0 ? {} : { signedHere: signed }) }, `${[...pendingText({ machine: { name: answer.self.name, policyMode: answer.policyMode }, adminKeyHere: answer.adminKeyHere, summary, logPresent: answer.logPresent, now: nowSeconds, where: 'this machine', full: args.full === true, extraNote: limitation, notices, ...(oldHidden === undefined ? {} : { oldHidden }) }), ...setsText, ...(signed.length === 0 ? [] : ['', ...layoutSignedHere(signed)])].join('\n')}\n`);
    return EXIT.ok;
  }
  emit(answer, `${layoutHistory({ machineName: answer.self.name, now: nowSeconds, history: summary.history, historyTotal: summary.historyTotal, logPresent: answer.logPresent, full: args.full === true, when: ago, limitation }).join('\n')}\n`);
  return EXIT.ok;
}

/** `machine requests --deny <id> [--reason <text>]`: the daemon that holds the request refuses it. Restricting, no signature; the answer names what was denied. */
async function runDeny(ctx: CommandContext, id: string, reason: string | undefined): Promise<number> {
  const { args, rest, io, configDir, fail, emit } = ctx;
  if (rest.length > 1 || args.history === true || args.limit !== undefined || args.since !== undefined || args.event !== undefined || args.peer !== undefined || args.includeOld === true) {
    return usageFail(ctx, problem('--deny takes only the id (and --reason).', `machine requests${rest[0] === undefined ? '' : ` ${rest[0]}`} --deny ${id}`, 'the id is shown by `machine requests` (on the machine that holds it) or `machine requests <machine>`'));
  }
  if (rest.length === 1) {
    // A request held on ANOTHER machine (decision 85): sent over the authenticated channel, accepted only from a machine of its notice-recipients list. No passphrase.
    const machine = rest[0] as string;
    const nowSeconds = Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
    const sent = await denyRemoteCommand(configDir, { peer: machine, id, ...(reason !== undefined ? { reason } : {}) }, nowSeconds, { allowLocal: io.allowLoopbackPeers === true, ...(args.address !== undefined ? { address: args.address } : {}) });
    if (!sent.ok) {
      if (sent.reason === 'bad-deny' || sent.reason === 'ambiguous' || sent.reason === 'bad-reason' || sent.reason === 'unknown-peer') {
        // A reason that is refused is fixed by the reason; the other refusals by the id, which `machine requests <machine>` lists.
        return usageFail(ctx, problem(sent.message.replace(/\.?$/, '.'), sent.reason === 'bad-reason' ? `machine requests ${machine} --deny ${id} --reason "<reason>"` : sent.reason === 'unknown-peer' ? 'machine list' : `machine requests ${machine}`));
      }
      return fail(sent.message, EXIT.failure);
    }
    emit(sent, `[ok] denied the request ${sent.id.slice(0, 8)} held on ${sent.peer?.name ?? machine}: its caller is answered refused (denied)${reason !== undefined ? ' with your reason' : ''}\n`);
    return EXIT.ok;
  }
  const client = createDaemonClient({ configDir, commands: makeCommands(configDir, appVersion) });
  const r = (await client.send('deny', { id, ...(reason !== undefined ? { reason } : {}) })) as Awaited<ReturnType<ReturnType<typeof makeCommands>['deny']>>;
  if (!r.ok) {
    if (r.reason === 'bad-reason' || r.reason === 'too-short' || r.reason === 'ambiguous') {
      return usageFail(ctx, problem(r.message.replace(/\.?$/, '.'), r.reason === 'bad-reason' ? `machine requests --deny ${id} --reason "<reason>"` : 'machine requests'));
    }
    return fail(r.message, EXIT.failure);
  }
  emit(r, `[ok] denied ${r.shell} "${r.command}" from ${r.peer.slice(0, 8)}: its caller is answered refused (denied)${reason !== undefined ? ` with your reason` : ''}
`);
  return EXIT.ok;
}

export { DEFAULT_HISTORY_LIMIT, DEFAULT_PENDING_LIMIT };

/** The policies this machine signed for the other machines; a record that cannot be read is said on stderr with its fix (the rest of the view is still shown). */
function signedHere(ctx: CommandContext, now: number): ReturnType<typeof signedHereRows> {
  try {
    const directory = loadNetwork(ctx.configDir, now).directory;
    return signedHereRows(ctx.configDir, readAdminPin(ctx.configDir).adminPublicKey, (uuid) => directory.find(uuid)?.name ?? `${uuid.slice(0, 8)} (not a trusted machine)`);
  } catch (e) {
    ctx.io.stderr(`[warn] what this machine signed for the others cannot be listed: ${(e as Error).message}\n`);
    return [];
  }
}

/** The open sets held by this machine, or undefined when its store cannot be read (said on stderr with the fix: the rest of the view is still shown). */
function localSets(ctx: CommandContext, now: number): { views: AdminSetView[]; total: number } | undefined {
  try {
    const { views, total } = openSetViews(readAllowSets(ctx.configDir), { policy: loadNetwork(ctx.configDir, now).policy, peer: '', now, usage: () => 0 }, REQUESTS_LIST_MAX_SETS);
    const parsed = views.flatMap((v) => {
      const p = parseSetView(v);
      if (p === undefined) {
        throw new Error('allow-sets.json holds a set this build cannot read: delete <configDir>/allow-sets.json, the callers send their manifest again');
      }
      return [p];
    });
    return { views: parsed, total };
  } catch (e) {
    ctx.io.stderr(`[warn] the allow sets of this machine cannot be listed: ${(e as Error).message}\n`);
    return undefined;
  }
}
