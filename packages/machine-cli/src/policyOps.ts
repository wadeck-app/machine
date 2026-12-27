import { existsSync } from 'node:fs';
import { clockSkewProblem, describeOpState, documentId, OP_STATUS_MAX_IDS, type OpStateText, type OpsStoreState, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { adminKeyFile, type Prompt } from './admin.js';
import { readOrigin } from './carryOrigin.js';
import { adminMachineUuid, adminRelayAccess, distributePolicyOp, formatForCli, type DistributionReport } from './distribute.js';
import { directDeliveryFor } from './directDelivery.js';
import { currentDeliveryWake } from './deliveryWake.js';
import { clockText } from './humanTime.js';
import { unreachableFix, type SessionRunner } from './editBase.js';
import { listOps } from './opOutbox.js';
import { askOpStatus } from './opStatusRemote.js';
import { noteOpsLevel } from './opsCapabilityStore.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import type { RelayClient } from './relayClient.js';
import { resolveTrustedPeer } from './cliWake.js';
import { withPeerSession } from './cliRequestsRemote.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

// `machine admin policy ops <machine> [--resend]` (policy-deltas-candidate.md 3.1, 3.2): what became of the restrictions signed HERE for a machine. The state comes from
// `op-status` (unsigned, display only: "reported by the machine, not verified": it never grants a right), the words and the fix from machine-core `describeOpState`.
// `--resend` sends again the ops the machine does not hold (the document id derives from the op id: a repeat is harmless).

export type OpsAnswerStatus =
  | { asked: true; opsLevel: number; store: OpsStoreState; retainedCount: number; peerNow: number }
  | { asked: false; reason: 'unreachable' | 'peer-too-old' | 'refused'; error: string };

export interface OpRow {
  op: SignedPolicyOp;
  /** The state as reported (`admitted`, `deferred:<reason>`...), `unknown` when the machine does not know the id, `not-asked` when it could not be asked. */
  state: string;
  text: OpStateText;
  summary: string;
  /** Machines that SAID they hold the document of this restriction (carriers.md WP-12): a claim, not a proof that it is applied. */
  heldBy: string[];
}

export interface PolicyOpsResult {
  rows: OpRow[];
  status: OpsAnswerStatus;
  resent?: { count: number; failed: boolean; out: string; err: string };
  /** `--resend` found nothing to send. */
  nothingToResend?: true;
  /** The origin copy file of this machine could not be read: the `held by` lines are missing (the list itself is complete). */
  originProblem?: string;
}

export interface PolicyOpsInput {
  target: { uuid: string; name: string };
  withSession: SessionRunner;
  /** Epoch seconds. */
  now: () => number;
  resend: boolean;
  prompt: Prompt;
  say: (text: string) => void;
  detail?: ((text: string) => void) | undefined;
  client?: RelayClient | undefined;
  /** Tests only. */
  distributeOp?: typeof distributePolicyOp | undefined;
}

/** One line: what the op does. */
export function opSummary(op: SignedPolicyOp): string {
  const items = op.body.items;
  const first = items[0];
  if (first === undefined) {
    return 'nothing';
  }
  const same = items.every((i) => i.action === first.action && i.list === first.list && i.text === first.text);
  if (items.every((i) => i.action === 'put' && i.list !== 'deny')) {
    return items.length === 1 ? `allow ${first.shell}  ${JSON.stringify(first.text)}` : `${items.length} allows (first: ${first.shell}  ${JSON.stringify(first.text)})`;
  }
  if (same && first.action === 'put') {
    return items.length === 1 ? `block ${first.shell}  ${JSON.stringify(first.text)}` : `block ${JSON.stringify(first.text)} (${items.map((i) => i.shell).join(', ')})`;
  }
  if (same && first.list === 'defaults') {
    return items.length === 4 ? `remove ${JSON.stringify(first.text)} (every shell)` : `remove ${items.map((i) => i.shell).join(', ')}  ${JSON.stringify(first.text)}`;
  }
  return `${items.length} items (first: ${first.action} ${first.shell}  ${JSON.stringify(first.text)})`;
}

const merge = (reports: DistributionReport[]): DistributionReport => ({
  delivered: reports.reduce((n, r) => n + r.delivered, 0),
  alreadyThere: reports.reduce((n, r) => n + r.alreadyThere, 0),
  failures: reports.flatMap((r) => r.failures),
  aborted: reports.some((r) => r.aborted),
  machines: 1,
  direct: reports.flatMap((r) => r.direct ?? []),
  fallbacks: reports.flatMap((r) => r.fallbacks ?? []),
  offline: reports.flatMap((r) => r.offline ?? []),
  warnings: [...new Set(reports.flatMap((r) => r.warnings ?? []))],
});

export async function runPolicyOpsQuery(configDir: string, i: PolicyOpsInput): Promise<PolicyOpsResult> {
  const { target } = i;
  const ops = listOps(configDir, target.uuid);
  const now = i.now();
  if (ops.length === 0) {
    return { rows: [], status: { asked: false, reason: 'unreachable', error: 'nothing to ask' } };
  }

  // Op-status is unsigned and cheap: no passphrase, at most 64 ids per question.
  const states = new Map<string, string>();
  let status: OpsAnswerStatus;
  const asked = await i.withSession(async (session) => {
    let last: Extract<Awaited<ReturnType<typeof askOpStatus>>, { ok: true }> | undefined;
    for (let at = 0; at < ops.length; at += OP_STATUS_MAX_IDS) {
      const result = await askOpStatus(session, ops.slice(at, at + OP_STATUS_MAX_IDS).map((o) => o.body.id));
      if (!result.ok) {
        return result;
      }
      for (const entry of result.answer.results) states.set(entry.id, entry.state);
      last = result;
    }
    return last as NonNullable<typeof last>;
  });
  if (!asked.ok) {
    status = { asked: false, reason: 'unreachable', error: asked.error };
  } else if (!asked.value.ok) {
    status = { asked: false, reason: asked.value.reason === 'peer-too-old' ? 'peer-too-old' : 'refused', error: asked.value.message };
  } else {
    const a = asked.value.answer;
    status = { asked: true, opsLevel: a.opsLevel, store: a.store, retainedCount: a.retainedCount, peerNow: a.now };
    try {
      noteOpsLevel(configDir, { target: target.uuid, level: a.opsLevel, source: 'op-status', now, writes: a.writes === true });
    } catch (e) {
      i.say(`[warn] what ${target.name} supports could not be remembered: ${(e as Error).message}\n`);
    }
  }

  // Which machines said they hold the document of each restriction (carry-origin.json); a damaged file is said, the list is not stopped by it.
  const heldById = new Map<string, string[]>();
  let originProblem: string | undefined;
  try {
    for (const e of readOrigin(configDir, now)) if (e.meta.kind === 'policy-op' && e.meta.to === target.uuid && e.applied === undefined) {
      heldById.set(e.meta.id, e.holders.map((h) => h.name));
    }
  } catch (e) {
    originProblem = (e as Error).message;
  }

  const rows: OpRow[] = ops.map((op) => {
    const state = status.asked ? (states.get(op.body.id) ?? 'unknown') : 'not-asked';
    const ctx = { name: target.name, now, notAfter: op.body.notAfter };
    const text: OpStateText =
      state === 'not-asked' && now <= op.body.notAfter ? { label: 'waiting', cause: `state not known: ${target.name} was not asked`, fix: '', final: false } : describeOpState(state === 'not-asked' ? 'unknown' : state, ctx);
    return { op, state, text, summary: opSummary(op), heldBy: heldById.get(documentId(`v2:policy-op:${target.uuid}:${op.body.id}`)) ?? [] };
  });

  const result: PolicyOpsResult = { rows, status, ...(originProblem !== undefined ? { originProblem } : {}) };
  if (!i.resend) {
    return result;
  }

  // Never what is final, never an expired op: a new one is signed for that. When the machine could not be asked, every op still inside its window goes (a repeat is harmless).
  const again = rows.filter((r) => !r.text.final && now <= r.op.body.notAfter);
  if (again.length === 0) {
    return { ...result, nothingToResend: true };
  }
  if (!existsSync(adminKeyFile(configDir))) {
    throw new Error(`this machine has no admin key (${adminKeyFile(configDir)} does not exist): restrictions are sent with the admin key. Run this on the machine that signed them`);
  }
  const pair = await unlockAdminKeyRetry(configDir, i.prompt, asLines(i.say));
  const access = adminRelayAccess(configDir, i.client);
  const deliver = i.distributeOp ?? distributePolicyOp;
  const sender = {
    client: access.client,
    adminPrivateKeyPkcs8: pair.privateKeyPkcs8,
    adminUuid: adminMachineUuid(configDir),
    now: i.now,
    configDir,
    direct: directDeliveryFor(configDir, { now: i.now, wake: currentDeliveryWake() }),
  };
  const reports: DistributionReport[] = [];
  for (const r of again) reports.push(await deliver(r.op, sender));
  const formatted = formatForCli(merge(reports), 'the restrictions', `machine admin policy ops ${target.name} --resend`, { configDir, detail: i.detail });
  return { ...result, resent: { count: again.length, failed: formatted.failed, out: formatted.out, err: formatted.err } };
}

const STORE_WORDS: Partial<Record<OpsStoreState, string>> = { damaged: 'is damaged', missing: 'lost a file', 'rolled-back': 'was rolled back to an older state', io: 'cannot be read or written' };

/** What the person reads. */
export function opsListLines(name: string, r: PolicyOpsResult, now: number): string[] {
  if (r.rows.length === 0) {
    return [`No restriction was signed here for ${name}: \`machine admin allow ${name} --remove -- <command>\` or \`machine admin block ${name} -- <command>\` sign one`];
  }
  const lines: string[] = [];
  lines.push(r.status.asked ? `Restrictions signed here for ${name} (${r.rows.length}), state reported by ${name}, not verified:` : `Restrictions signed here for ${name} (${r.rows.length}):`);
  for (const row of r.rows) {
    lines.push(`  ${row.op.body.id.slice(0, 8)}  ${row.summary}  ${row.text.label}  (signed ${clockText(row.op.body.issuedAt, now)})`);
    if (row.text.label !== 'applied' && row.text.label !== 'lifted') {
      lines.push(`      ${row.text.cause}`);
      if (row.text.fix !== '') {
        lines.push(`      Fix: ${row.text.fix}`);
      }
      if (row.heldBy.length > 0) {
        lines.push(`      held by ${row.heldBy.join(', ')} (reported by them): ${name} applies it when it is back; "applied" needs ${name} to say so`);
      }
    }
  }
  if (r.originProblem !== undefined) {
    lines.push(`[warn] ${r.originProblem}: the "held by" lines are missing`);
  }
  const s = r.status;
  if (!s.asked) {
    lines.push(s.reason === 'unreachable' ? `[warn] ${name} cannot be reached (${s.error}): the state of the restrictions above is not known. ${unreachableFix(name)}` : `[warn] ${s.error}`);
  } else {
    const word = STORE_WORDS[s.store];
    if (word !== undefined) {
      lines.push(`[warn] the restriction store of ${name} ${word}: no policy is in force there. Fix: \`machine admin policy reset ${name}\` explains the repair`);
    }
    if (s.retainedCount > 0) {
      lines.push(`${name} holds ${s.retainedCount} restriction(s) in force on top of its policy (every admin machine's)`);
    }
    const skew = clockSkewProblem(name, s.peerNow, now);
    if (skew !== undefined) {
      lines.push(`[warn] ${skew}`);
    }
  }
  if (r.nothingToResend === true) {
    lines.push('--resend: nothing to send again (what is applied, lifted, refused or expired is never sent again; an expired restriction is signed again as a new one)');
  }
  if (r.resent !== undefined) {
    lines.push(`--resend: sent again: ${r.resent.count} restriction(s)`);
  }
  return lines;
}

/** The command: `machine admin policy ops <machine> [--resend]`. */
export async function runPolicyOps(ctx: CommandContext, prompt: Prompt): Promise<number> {
  const { rest, io, configDir, out, emit, args } = ctx;
  const epochSeconds = (): number => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const usage = 'usage: machine admin policy ops <machine> [--resend] (what became of the restrictions signed here for that machine; no passphrase unless --resend sends one again)';
  // rest = ['policy', 'ops', <machine>]
  if (rest[2] === undefined) {
    return usageFail(ctx, problem('`machine admin policy ops` needs a machine.', 'machine admin policy ops <machine>', usage));
  }
  if (rest.length > 3) {
    return usageFail(ctx, arityProblem('admin policy ops', rest[2], undefined, rest[3], usage));
  }
  const trusted = resolveTrustedPeer(ctx, rest[2], { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.refresh);
  if ('exit' in trusted) {
    return trusted.exit;
  }
  const { peer } = trusted;
  const target = { uuid: peer.peerId, name: peer.name };
  let result: PolicyOpsResult;
  try {
    out.progress(`Asking ${peer.name}...`);
    result = await runPolicyOpsQuery(configDir, { target, withSession: (use) => withPeerSession(ctx, trusted, use), now: epochSeconds, resend: args.resend === true, prompt, say: io.stderr, detail: out.detail });
  } catch (e) {
    return out.fail((e as Error).message, 'check the file or key named above, then run the command again', EXIT.failure);
  }
  const lines = opsListLines(peer.name, result, epochSeconds());
  const json = {
    machine: peer.name,
    uuid: target.uuid,
    asked: result.status.asked,
    ...(result.status.asked ? { opsLevel: result.status.opsLevel, store: result.status.store, retainedCount: result.status.retainedCount } : {}),
    ops: result.rows.map((r) => ({ id: r.op.body.id, summary: r.summary, state: r.state, heldBy: r.heldBy, label: r.text.label, cause: r.text.cause, fix: r.text.fix, notAfter: r.op.body.notAfter })),
    ...(result.resent === undefined ? {} : { resent: result.resent.count }),
  };
  emit(json, `${lines.join('\n')}\n${result.resent?.out ?? ''}`);
  if (result.resent !== undefined && result.resent.err !== '') {
    io.stderr(result.resent.err);
  }
  if (result.rows.length > 0 && !result.status.asked && result.status.reason === 'unreachable' && args.resend !== true) {
    return out.fail(`${peer.name} cannot be reached (${result.status.error}): the state of its restrictions is not known`, unreachableFix(peer.name).replace(/\. Nothing was signed$/, ''), EXIT.failure);
  }
  return result.resent?.failed === true ? EXIT.failure : EXIT.ok;
}
