import { existsSync } from 'node:fs';
import { buildResetBody, signPolicy, type PolicyBody, type PolicyReadAnswer } from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin, type Prompt } from './admin.js';
import { adminRelayAccess, type distributePolicy } from './distribute.js';
import { unreachableFix, type SessionRunner } from './editBase.js';
import { policyAuditVia, type PolicyAuditWriter } from './policyAuditCli.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { PEER_NO_OPS_READ_MESSAGE, readPolicyWithOps } from './policyReadRemote.js';
import { policyPendingFile, readPolicyRecord } from './policyRecord.js';
import { sendSignedPolicy, type PolicyDelivery } from './policySend.js';
import { PromptTimeoutError } from './prompt.js';
import type { RelayClient } from './relayClient.js';
import { resolveTrustedPeer } from './cliWake.js';
import { withPeerSession } from './cliRequestsRemote.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

// `machine admin policy reset <machine>` (policy-deltas-candidate.md 2.3, decisions 34 and 54): the signed repair of a restriction store that cannot be read. The machine issues
// a token bound to the damaged file when it is asked with the extended read; the reset policy carries that token on the reset base and REPLACES the store: every restriction
// retained there is dropped without being read. Only the `damaged` state has a token; `missing`, `rolled-back` and `io` are explained and NOT repaired here (stated gap).

export type ResetResult =
  | { kind: 'reset'; version: number; delivery: PolicyDelivery; failed: boolean; out: string }
  | { kind: 'not-needed'; store: string }
  | { kind: 'not-supported'; state: string; message: string; floor: number }
  | { kind: 'failed'; reason: string; cause: string; fix: string };

export interface ResetInput {
  target: { uuid: string; name: string };
  selfUuid: string;
  withSession: SessionRunner;
  /** Epoch seconds. */
  now: () => number;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  warn?: ((text: string) => void) | undefined;
  detail?: ((text: string) => void) | undefined;
  client?: RelayClient | undefined;
  audit?: PolicyAuditWriter | undefined;
  /** Tests only: replaces the delivery of the signed policy. */
  distribute?: typeof distributePolicy | undefined;
}

const failed = (reason: string, cause: string, fix: string): ResetResult => ({ kind: 'failed', reason, cause, fix });

export async function runPolicyResetFlow(configDir: string, i: ResetInput): Promise<ResetResult> {
  const { target } = i;
  if (!existsSync(adminKeyFile(configDir))) {
    return failed('no-admin-key', `this machine has no admin key (${adminKeyFile(configDir)} does not exist): a reset is signed with the admin key`, 'run this on the machine that holds the admin key (`machine admin key accept` takes a copy sent by another machine)');
  }
  const pin = readAdminPin(configDir);
  // The probe comes BEFORE the passphrase, so that nobody types it for a machine that cannot answer.
  const probe = await i.withSession(async () => undefined);
  if (!probe.ok) {
    return failed('unreachable', `${target.name} cannot be reached (${probe.error})`, unreachableFix(target.name));
  }

  const pair = await unlockAdminKeyRetry(configDir, i.prompt, asLines(i.say));
  const read = await i.withSession((session) => readPolicyWithOps(session, { adminPrivateKeyPkcs8: pair.privateKeyPkcs8, source: i.selfUuid, target: target.uuid, now: i.now() }));
  if (!read.ok) {
    return failed('unreachable', `${target.name} cannot be reached (${read.error})`, unreachableFix(target.name));
  }
  if (!read.value.ok) {
    if (read.value.reason === 'peer-ops-unsupported') {
      return failed('peer-ops-unsupported', `${target.name} runs an older build that cannot hold restrictions: there is no restriction store to reset`, PEER_NO_OPS_READ_MESSAGE.split('. ')[1]?.replace(/^Update/, 'update') ?? 'update it with `machine cli update` on that machine');
    }
    return failed(read.value.reason, `could not read the restriction store of ${target.name} (${read.value.reason})`, read.value.message);
  }
  const first: PolicyReadAnswer = read.value.pages[0] as PolicyReadAnswer;
  if (first.mode === 'local') {
    return failed('mode-local', `"${target.name}" manages its own allow list (policy mode local): it has no restriction store and an admin signature would be refused there`, 'run `machine policy delegate` on that machine to give the list back to the admin first');
  }
  const ops = first.ops;
  if (ops === undefined) {
    return failed('no-ops-section', `${target.name} answered without the state of its restriction store`, `update ${target.name} with \`machine cli update\`, then run the command again`);
  }
  if (ops.state === 'ok' || ops.state === 'old-layout') {
    return { kind: 'not-needed', store: ops.state };
  }
  if (ops.state !== 'damaged') {
    return { kind: 'not-supported', state: ops.state, message: ops.message ?? 'no detail', floor: ops.floor ?? first.highestSeen };
  }
  if (ops.reset === undefined) {
    return failed('no-token', `${target.name} reports its restriction store damaged but issued no reset token (${ops.message ?? 'no detail'})`, 'run the command again (a token is issued at each read of a damaged store); if it persists, update the machine with `machine cli update`');
  }

  // The base: the last verified copy held here, else nothing. A damaged copy is not a base (said), never silently used.
  let copy: PolicyBody | undefined;
  try {
    copy = readPolicyRecord(configDir, target.uuid, pin.adminPublicKey)?.body;
  } catch (e) {
    i.say(`[warn] ${(e as Error).message}\n`);
  }
  const body = buildResetBody(copy, { target: target.uuid, adminKeyId: pin.adminKeyId, now: i.now() }, ops.reset);
  i.say(`The restriction store of ${target.name} is damaged: ${ops.message ?? 'no detail'}\n`);
  i.say(`[warn] a reset DROPS every restriction retained on ${target.name} without reading them: the blocks and removals held in the damaged file are no longer in force until you sign them again. It WIDENS what ${target.name} can run, so it needs your signature\n`);
  i.say(
    copy === undefined
      ? `[warn] no verified copy of the policy of ${target.name} is held here: the reset gives it an EMPTY policy (nothing allowed) until you sign one. \`machine admin allow ${target.name} -- <command>\` then builds on a read\n`
      : `The reset policy is built on the last verified copy held here (version ${copy.version}: ${copy.defaults.length} default entr${copy.defaults.length === 1 ? 'y' : 'ies'}, ${(copy.deny ?? []).length} block(s)); it is NOT a read of ${target.name}, which has no readable policy\n`,
  );
  i.say(`After it: \`machine admin policy ops ${target.name}\` lists the restrictions signed here; sign again the ones you still want\n`);

  let answer: string;
  try {
    answer = await i.ask(`Reset the restriction store of "${target.name}": sign policy version ${body.version} (drops its retained restrictions) and send it? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw new Error(`no terminal to confirm the reset: run \`machine admin policy reset ${target.name}\` in a terminal window. Nothing was signed`);
  }
  if (!/^\s*(y|yes)\s*$/i.test(answer)) {
    throw new Error('not confirmed: the reset was not confirmed. Nothing was signed or sent');
  }

  i.say('Signing...\n');
  const signed = signPolicy(body, pair.privateKeyPkcs8);
  const sent = await sendSignedPolicy({
    configDir,
    signed,
    previous: copy,
    audit: i.audit ?? policyAuditVia({ configDir }),
    target,
    toSelf: false,
    access: adminRelayAccess(configDir, i.client),
    adminPrivateKeyPkcs8: pair.privateKeyPkcs8,
    now: i.now,
    detail: i.detail,
    recordFile: policyPendingFile(configDir, target.uuid),
    then: `Then: \`machine admin policy refresh ${target.name}\` reads what ${target.name} enforces now`,
    notInForce: `[warn] the reset is NOT applied on "${target.name}" yet: no policy is in force there until it is`,
    ...(i.distribute !== undefined ? { distribute: i.distribute } : {}),
    install: () => undefined,
  });
  i.say(sent.out);
  if (sent.err !== '') {
    (i.warn ?? i.say)(sent.err);
  }
  return { kind: 'reset', version: body.version, delivery: sent.delivery, failed: sent.failed, out: sent.out + sent.err };
}

/** What the person reads for the results that signed nothing. */
export function resetLines(name: string, r: ResetResult): string[] {
  if (r.kind === 'not-needed') {
    return [`The restriction store of ${name} is fine (${r.store}): nothing to reset, nothing was signed`];
  }
  if (r.kind === 'not-supported') {
    return [
      `The restriction store of ${name} is ${r.state}: ${r.message}`,
      `No reset token exists for this state (a token is bound to a damaged file). The rollback floor of ${name} is version ${r.floor}. Recovery is a whole policy signed on that version; the CLI does not build it yet (policy-deltas-candidate.md, decision 59). Nothing was signed`,
    ];
  }
  return [];
}

/** The command: `machine admin policy reset <machine>`. */
export async function runPolicyReset(ctx: CommandContext, prompt: Prompt, ask: (label: string) => Promise<string>): Promise<number> {
  const { rest, io, configDir, out, emit, args } = ctx;
  const epochSeconds = (): number => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const usage = 'usage: machine admin policy reset <machine> (repairs a restriction store that cannot be read: drops what it retained, after a confirmation and the admin passphrase)';
  if (rest[2] === undefined) {
    return usageFail(ctx, problem('`machine admin policy reset` needs a machine.', 'machine admin policy reset <machine>', usage));
  }
  if (rest.length > 3) {
    return usageFail(ctx, arityProblem('admin policy reset', rest[2], undefined, rest[3], usage));
  }
  const trusted = resolveTrustedPeer(ctx, rest[2], { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.refresh);
  if ('exit' in trusted) {
    return trusted.exit;
  }
  const { peer, self } = trusted;
  out.progress(`Asking ${peer.name}...`);
  const r = await runPolicyResetFlow(configDir, {
    target: { uuid: peer.peerId, name: peer.name },
    selfUuid: self.uuid,
    withSession: (use) => withPeerSession(ctx, trusted, use),
    now: epochSeconds,
    prompt,
    ask,
    say: args.json ? io.stderr : io.stdout,
    warn: io.stderr,
    detail: out.detail,
  });
  if (r.kind === 'failed') {
    return out.fail(r.cause, r.fix, EXIT.failure);
  }
  emit(r, `${resetLines(peer.name, r).map((l) => `${l}\n`).join('')}`);
  return r.kind === 'reset' && r.failed ? EXIT.failure : r.kind === 'not-supported' ? EXIT.failure : EXIT.ok;
}
