import { recordPeerMode } from './peerModes.js';
import { existsSync } from 'node:fs';
import { REQUESTS_LIST_MAX_GROUPS, clockSkewProblem, planSetAliases, planSetEntries, splitOldRefusals, type AdminSetView, type PolicyBody, type ReadRequestsListAnswer } from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin, type Prompt } from './admin.js';
import { unlockAdminKeyRetry } from './passphraseRetry.js';
import { askFailureText, noAdminKeyText } from './requestsRemoteText.js';
import { readPolicyRecord } from './adminAllow.js';
import { nothingLeft, setBlockLines } from './allowSetBlock.js';
import { platformOfShell } from './allowText.js';
import { pendingText } from './cliRequests.js';
import { readRequestsSettings } from './requestsSettings.js';
import { connectionOf, makeWakeEnv, pinnedOf, resolveTrustedPeer, stderrSinks, targetFor, wakeSettingsFor, type TrustedPeer } from './cliWake.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { connectWithWake } from './wakeConnect.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { confirmFromAnswer } from './noticeRecipientsSent.js';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { listRequestsOnPeer, peekRequestsOnPeer, type ListRequestsResult } from './requestsRemote.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

// `machine requests <machine>` and `machine requests --all` (decision 74): the ADMIN machine asks peers for the requests they refused because
// the command is not allowed. Read-only on both sides. The request is signed with the admin key (one passphrase for all the peers), so only the
// admin can read what the other machines tried. Pending list only: the history stays local (it is the audit log of the machine itself).

interface PeerOutcome {
  name: string;
  uuid: string;
  ok: boolean;
  answer?: ReadRequestsListAnswer;
  error?: string;
  /** Why the peek was refused (`not-a-recipient`, `peer-too-old`, ...): the admin machine may then sign the list instead. */
  reason?: string;
  /** Old refusals taken out of `answer.pending` (decision 212). */
  oldRefusalsHidden?: { count: number; keepDays: number };
}

export async function runRemoteRequests(ctx: CommandContext, prompt: Prompt): Promise<number> {
  const { args, rest, io, configDir, fail, emit, out } = ctx;
  const epochSeconds = () => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const detail = 'usage: machine requests <machine> [--limit <n>] | machine requests --all [--limit <n>] (asks the peers, admin machine only; `machine requests` alone reads this machine)';
  if (rest.length > 1) {
    return usageFail(ctx, arityProblem('requests', rest[0] as string, undefined, rest[1], detail));
  }
  if (rest.length === 1 && args.all === true) {
    return usageFail(ctx, problem('a machine and --all cannot be combined.', 'machine requests --all', detail));
  }
  if (args.history === true || args.since !== undefined || args.event !== undefined || args.peer !== undefined) {
    return usageFail(ctx, problem('--history, --since, --event and --peer are local only.', 'machine requests --history', 'the history of a machine is its own audit log: run `machine requests --history` on that machine (the remote view lists the pending requests only)'));
  }
  if (args.all === true && args.address !== undefined) {
    return usageFail(ctx, problem('--address names the address of ONE machine: it cannot be used with --all.', `machine requests <machine> --address ${args.address}`));
  }
  let limit = REQUESTS_LIST_MAX_GROUPS;
  if (args.limit !== undefined) {
    const n = Number(args.limit);
    if (!/^\d+$/.test(args.limit) || n < 1 || n > REQUESTS_LIST_MAX_GROUPS) {
      return usageFail(ctx, problem(`--limit must be a whole number from 1 to ${REQUESTS_LIST_MAX_GROUPS} for a remote list, got "${args.limit}".`, `machine requests ${rest[0] ?? '--all'} --limit 20`));
    }
    limit = n;
  }

  const haveAdminKey = existsSync(adminKeyFile(configDir));
  let self;
  let keepDays: number;
  try {
    // Read before any peer is asked: a damaged file is said before the passphrase.
    keepDays = readRequestsSettings(configDir).refusedKeepDays;
    self = readMachine(configDir);
  } catch (e) {
    return fail((e as Error).message);
  }
  const network = loadNetwork(configDir, epochSeconds());
  let peers: TrustedPeer[];
  if (args.all === true) {
    peers = network.directory.machines().flatMap((m) => {
      const peer = network.directory.find(m.uuid);
      return peer === undefined ? [] : [{ self, peer }];
    });
    if (peers.length === 0) {
      return fail('this machine has no trusted peer to ask: see `machine list`');
    }
  } else {
    const trusted = resolveTrustedPeer(ctx, rest[0] as string, { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.requests);
    if ('exit' in trusted) {
      return trusted.exit;
    }
    peers = [trusted];
  }

  // First WITHOUT the admin key (D-requests-peek): a peer that lists this machine among its notice recipients answers, no passphrase. Only a peer that refuses
  // (not a recipient, too old to know the frame) is asked with a signed request, and only when this machine holds the admin key.
  const outcomes: PeerOutcome[] = [];
  for (const trusted of peers) {
    const { peer } = trusted;
    // A connection (and a wake) can take seconds: say who is being asked at once.
    out.progress(`Asking ${peer.name}...`);
    const outcome: PeerOutcome = { name: peer.name, uuid: peer.peerId, ok: false };
    outcomes.push(outcome);
    const asked = await askPeer(ctx, trusted, (session) => peekRequestsOnPeer(session, { limit }));
    if (asked.ok) {
      outcome.ok = true;
      outcome.answer = asked.answer;
    } else {
      outcome.error = asked.error;
      if (asked.reason !== undefined) {
        outcome.reason = asked.reason;
      }
    }
  }
  const signable = outcomes.filter((o) => !o.ok && haveAdminKey && (o.reason === 'not-a-recipient' || o.reason === 'peer-too-old'));
  if (signable.length > 0) {
    // One unlock for every peer that needs it; a wrong passphrase is asked again. What is signed is a fact for the log.
    out.detail(`signing a read-only request to list the pending requests of ${signable.map((o) => o.name).join(', ')} (nothing is run, nothing is changed)`);
    const pair = await unlockAdminKeyRetry(configDir, prompt, (line) => io.stderr(`${line}\n`));
    io.stderr('Signing...\n');
    for (const outcome of signable) {
      const trusted = peers.find((t) => t.peer.peerId === outcome.uuid) as TrustedPeer;
      const asked = await askPeerForRequests(ctx, trusted, pair.privateKeyPkcs8, self.uuid, limit);
      delete outcome.reason;
      if (asked.ok) {
        outcome.ok = true;
        outcome.answer = asked.answer;
        delete outcome.error;
      } else {
        outcome.error = asked.error;
      }
    }
  } else if (!haveAdminKey && outcomes.some((o) => !o.ok && (o.reason === 'not-a-recipient' || o.reason === 'peer-too-old'))) {
    // Said once, with the way out: this machine cannot sign the list itself.
    const missing = noAdminKeyText();
    out.warn(missing.cause, missing.fix);
  }

  const now = epochSeconds();
  const text: string[] = [];
  for (const o of outcomes) {
    if (!o.ok || o.answer === undefined) {
      const why = askFailureText(o.name, o.error ?? 'no answer', o.reason);
      out.fail(why.cause, why.fix, EXIT.failure);
      continue;
    }
    const a = o.answer;
    // The times of a held request are the clock of the target: shifted onto this machine's clock like the ages below, so the time left is right on both.
    if (!a.chain.ok) {
      io.stderr(`[warn] the audit log of ${o.name} is broken at line ${a.chain.line}: what follows is not listed. Keep a copy of it on that machine for the investigation, then move it away (\`machine requests\` there says more)\n`);
    }
    if (text.length > 0) {
      text.push('');
    }
    // Old refusals are decided by THIS machine (decision 212), with the times of the peer moved onto this clock.
    let pending = { pending: a.pending, pendingTotal: a.pendingTotal };
    if (args.includeOld !== true) {
      const split = splitOldRefusals(a, now, keepDays, now - a.now);
      pending = { pending: split.pending, pendingTotal: split.pendingTotal };
      if (split.hidden > 0) {
        o.oldRefusalsHidden = { count: split.hidden, keepDays };
        o.answer = { ...a, ...pending };
      }
    }
    text.push(...pendingText({ machine: { name: o.name, policyMode: a.policyMode }, adminKeyHere: true, full: args.full === true, summary: { waiting: a.waiting.map((w) => ({ ...w, since: w.since + (now - a.now), deadline: w.deadline + (now - a.now) })), ...pending, allowedNow: a.allowedNow }, logPresent: true, now, where: o.name, ...(o.oldRefusalsHidden === undefined ? {} : { oldHidden: o.oldRefusalsHidden }) }));
    text.push(...allowSetsSection(ctx, o.name, o.uuid, a, now));
    // The clock of the peer is not the one used for the ages: a large gap is worth a line.
    const clockProblem = clockSkewProblem(o.name, a.now, now);
    if (clockProblem !== undefined) {
      text.push(`[warn] ${clockProblem}`);
    }
  }
  const failed = outcomes.filter((o) => !o.ok).length;
  emit({ machines: outcomes }, `${text.join('\n')}${text.length > 0 ? '\n' : ''}`);
  return failed > 0 ? EXIT.failure : EXIT.ok;
}

/** Asks ONE peer for its requests with the admin key (already unlocked by the caller): connection, wake, signed read-only request, the record of the notice-recipients list. */
export async function askPeerForRequests(ctx: CommandContext, trusted: TrustedPeer, adminPrivateKeyPkcs8: Uint8Array, selfUuid: string, limit: number): Promise<{ ok: true; answer: ReadRequestsListAnswer } | { ok: false; error: string }> {
  const epochSeconds = () => Math.floor((ctx.io.now?.() ?? new Date()).getTime() / 1000);
  return askPeer(ctx, trusted, (session) => listRequestsOnPeer(session, { adminPrivateKeyPkcs8, source: selfUuid, target: trusted.peer.peerId, limit, now: epochSeconds() }));
}

/** Connects to ONE peer (wake included), sends what `ask` sends (a signed list or an unsigned peek), records the notice-recipients list the answer tells. */
async function askPeer(ctx: CommandContext, trusted: TrustedPeer, ask: (session: PeerSession) => Promise<ListRequestsResult>): Promise<{ ok: true; answer: ReadRequestsListAnswer } | { ok: false; error: string; reason?: string }> {
  const { io, configDir } = ctx;
  const epochSeconds = () => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const { peer } = trusted;
  const asked = await withPeerSession(ctx, trusted, async (session) => {
    const result = await ask(session);
    if (!result.ok) {
      return { ok: false as const, error: `${result.reason}: ${result.message}`, reason: result.reason };
    }
    // Which notice-recipients list this peer holds, kept for `machine admin notify-to --list`; a record that cannot be written is a warning, never a failure.
    const recordProblem = confirmFromAnswer(configDir, peer.peerId, result.answer, epochSeconds());
    if (recordProblem !== undefined) {
      io.stderr(`[warn] ${recordProblem}\n`);
    }
    // The allow list mode the peer reports: remembered so that the commands that sign a policy for it can refuse a peer in mode local BEFORE the passphrase (MACH-168 (b)).
    try {
      recordPeerMode(configDir, peer.peerId, result.answer.policyMode, epochSeconds());
    } catch (e) {
      io.stderr(`[warn] the mode of ${peer.peerId} (${result.answer.policyMode}) could not be remembered: ${(e as Error).message}\n`);
    }
    return { ok: true as const, answer: result.answer };
  });
  return asked.ok ? asked.value : { ok: false, error: asked.error };
}

/**
 * Connects to ONE peer (settings, wake, handshake), runs `use` on the open session and always closes it. A connection that cannot be made, or an exception of
 * `use`, is an `error` text (never thrown): the callers say it with their own next step.
 */
export async function withPeerSession<T>(ctx: CommandContext, trusted: TrustedPeer, use: (session: PeerSession) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  const { peer } = trusted;
  try {
    const read = connectionOf(ctx, peer);
    if (!read.ok) {
      return { ok: false, error: 'its connection settings are unreadable (reported above)' };
    }
    const wake = wakeSettingsFor(ctx, peer, read.connection);
    if (!wake.ok) {
      return { ok: false, error: `${wake.message} Fix: ${wake.fix}` };
    }
    const sinks = stderrSinks(ctx);
    const target = await targetFor(ctx, peer, read.connection, sinks.warn);
    const { connected } = await connectWithWake(makeWakeEnv(ctx, trusted, { requestedBy: 'run', sinks, pinned: pinnedOf(read.connection) }), target, wake.settings);
    try {
      return { ok: true, value: await use(connected.session) };
    } finally {
      connected.session.close();
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** The sets of a peer on THIS machine's clock (the times of the target are shifted like the ages of the held requests). */
export function shiftedSets(answer: ReadRequestsListAnswer, now: number): AdminSetView[] {
  const shift = now - answer.now;
  return (answer.sets ?? []).map((v) => ({ ...v, createdAt: v.createdAt + shift, expiresAt: v.expiresAt + shift }));
}

/** The block ALLOW SETS of `machine requests <machine>`: one block per open set, statuses against the last policy this machine signed for that peer. */
function allowSetsSection(ctx: CommandContext, name: string, uuid: string, answer: ReadRequestsListAnswer, now: number): string[] {
  const { io, configDir } = ctx;
  if (answer.setsError !== undefined) {
    io.stderr(`[warn] ${name} could not read its allow sets: ${answer.setsError}\n`);
  }
  const sets = shiftedSets(answer, now);
  if (sets.length === 0) {
    return [];
  }
  let current: PolicyBody | undefined;
  try {
    current = readPolicyRecord(configDir, uuid, readAdminPin(configDir).adminPublicKey)?.body;
  } catch (e) {
    io.stderr(`[warn] ${(e as Error).message}: the statuses below assume nothing is allowed yet on ${name}\n`);
  }
  return allowSetsLines(ctx, name, current, sets, answer.setsTotal ?? sets.length, now, answer.policyMode);
}

/** The block itself, for the sets of a peer (read over the channel) or of this machine (read from its store). `current`: the policy the statuses are computed against. */
export function allowSetsLines(ctx: CommandContext, name: string, current: PolicyBody | undefined, sets: AdminSetView[], total: number, now: number, policyMode?: 'admin' | 'local'): string[] {
  const { io } = ctx;
  if (sets.length === 0) {
    return [];
  }
  if (total > sets.length) {
    io.stderr(`[warn] ${name} holds ${total} sets that wait but only ${sets.length} are shown: decide these, then list again\n`);
  }
  // A set whose every entry is already allowed has nothing to decide: it is not listed.
  const blocks = sets.flatMap((view) => {
    const plan = view.entries.flatMap((e) => planSetEntries([e], view.declined, current, now, platformOfShell(e.shell), view.aliases));
    const aliasRows = planSetAliases(view.entries, view.aliases, current);
    return nothingLeft(plan, aliasRows) ? [] : [setBlockLines({ machine: name, view, plan, now, aliasRows, ...(policyMode === undefined ? {} : { policyMode }) })];
  });
  if (blocks.length === 0) {
    return [];
  }
  return ['', `ALLOW SETS on ${name} (${blocks.length} waiting): a caller asked for a whole set of commands in one request`, ...blocks.flatMap((b) => ['', ...b])];
}
