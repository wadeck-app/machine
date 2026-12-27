import { verifyFetchedOps, type PolicyReadAnswer, type SignedPolicy, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { unreachableFix, type SessionRunner } from './editBase.js';
import { adminKeyFile, readAdminPin, type Prompt } from './admin.js';
import { existsSync } from 'node:fs';
import { clockText } from './humanTime.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { fetchVerifiedBase, type FetchedBaseOutcome } from './policyBase.js';
import { readPolicyOnPeer, readPolicyWithOps, type ReadPolicyResult } from './policyReadRemote.js';
import { noteOpsLevel } from './opsCapabilityStore.js';
import { withPeerSession } from './cliRequestsRemote.js';
import { resolveTrustedPeer } from './cliWake.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

// `machine admin policy refresh <machine>` (policy-read-from-target.md, section 3): reads the CURRENT policy of a machine from that machine, verifies it and makes it
// the copy held here (the old one is moved aside, never deleted). Read-only on the target; it signs nothing but the read request. It is the explicit repair of a copy
// that fell behind (a machine at version 55, a record at 4) and the way to check where a machine stands.

export { unreachableFix, type SessionRunner };

export interface RefreshInput {
  target: { uuid: string; name: string };
  selfUuid: string;
  prompt: Prompt;
  /** One line of text with its line break (the wrong-passphrase messages). */
  say: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  withSession: SessionRunner;
}

export type RefreshResult =
  | { kind: 'refreshed'; outcome: Extract<FetchedBaseOutcome, { ok: true }>; /** The restrictions the machine holds on top of that policy (an older build, or an old layout, holds none). */ ops: { retained: SignedPolicyOp[]; opsLevel: number } | undefined }
  | { kind: 'failed'; reason: string; cause: string; fix: string };

/**
 * Probe, then ONE unlock, then the read. The probe (a connection, closed at once, the wake path included) comes BEFORE the passphrase so that nobody types it for a
 * machine that cannot answer; the read opens a new connection because the person may take a long time to type, and an idle session is not relied upon.
 */
export async function refreshPolicyOf(configDir: string, i: RefreshInput): Promise<RefreshResult> {
  if (!existsSync(adminKeyFile(configDir))) {
    return { kind: 'failed', reason: 'no-admin-key', cause: `this machine has no admin key (${adminKeyFile(configDir)} does not exist): the policy of another machine is read with the admin key`, fix: 'run this on the machine that holds the admin key (`machine setup <relay>` creates it, `machine admin key accept` takes a copy sent by another machine)' };
  }
  const pin = readAdminPin(configDir);
  const probe = await i.withSession(async () => undefined);
  if (!probe.ok) {
    return { kind: 'failed', reason: 'unreachable', cause: `${i.target.name} cannot be reached (${probe.error}): its policy is read from it before any change`, fix: unreachableFix(i.target.name) };
  }

  const pair = await unlockAdminKeyRetry(configDir, i.prompt, asLines(i.say));
  const extra: string[] = [];
  let ops: { retained: SignedPolicyOp[]; opsLevel: number } | undefined;
  const outcome = await fetchVerifiedBase(configDir, {
    target: i.target,
    adminPublicKey: pin.adminPublicKey,
    now: i.now(),
    read: async (): Promise<ReadPolicyResult> => {
      const input = { adminPrivateKeyPkcs8: pair.privateKeyPkcs8, source: i.selfUuid, target: i.target.uuid, now: i.now() };
      // The extended read (request v 2) tells what the machine holds beyond its policy and which op level it admits. An older build refuses it: said, then the plain read.
      const extended = await i.withSession((session) => readPolicyWithOps(session, input));
      if (!extended.ok) {
        return { ok: false, reason: 'unreachable', message: `${extended.error}. ${unreachableFix(i.target.name)}` };
      }
      if (extended.value.ok) {
        const pages: PolicyReadAnswer[] = extended.value.pages;
        const first = pages[0] as PolicyReadAnswer;
        if (first.ops !== undefined) {
          if (first.ops.state === 'ok' || first.ops.state === 'old-layout') {
            const fetched = verifyFetchedOps(pages, { adminPublicKey: pin.adminPublicKey, targetUuid: i.target.uuid, targetName: i.target.name });
            if (!fetched.ok) {
              return { ok: false, reason: fetched.reason, message: fetched.message };
            }
            ops = { retained: fetched.retained, opsLevel: fetched.opsLevel };
          }
          // What the machine ANSWERED is the knowledge (decision 49); a record that cannot be written is a warning, the read stands.
          try {
            noteOpsLevel(configDir, { target: i.target.uuid, level: first.ops.opsLevel, source: 'policy-read', now: i.now() });
          } catch (e) {
            extra.push(`[warn] what ${i.target.name} supports could not be remembered: ${(e as Error).message}`);
          }
        }
        return { ok: true, answer: first };
      }
      if (extended.value.reason !== 'peer-ops-unsupported') {
        return extended.value;
      }
      extra.push(`[warn] ${extended.value.message.split('. Nothing was signed')[0]}: its policy was read without its restrictions`);
      const plain = await i.withSession((session) => readPolicyOnPeer(session, input));
      return plain.ok ? plain.value : { ok: false, reason: 'unreachable', message: `${plain.error}. ${unreachableFix(i.target.name)}` };
    },
  });
  if (!outcome.ok) {
    return { kind: 'failed', reason: outcome.reason, cause: outcome.cause, fix: outcome.fix };
  }
  return { kind: 'refreshed', outcome: { ...outcome, warnings: [...outcome.warnings, ...extra] }, ops };
}

const entriesOf = (doc: SignedPolicy | undefined): string => {
  if (doc === undefined) {
    return 'nothing allowed';
  }
  const own = Object.keys(doc.body.peers).length;
  return `${doc.body.defaults.length} default entr${doc.body.defaults.length === 1 ? 'y' : 'ies'}${own > 0 ? `, ${own} peer list${own === 1 ? '' : 's'}` : ''}`;
};

/** What the person reads: where the machine stands, what changed in the copy held here, what was moved aside. */
export function refreshLines(name: string, o: Extract<FetchedBaseOutcome, { ok: true }>, now: number, ops?: { retained: SignedPolicyOp[] }): string[] {
  const lines: string[] = [];
  const { cache } = o;
  if (o.version === 0) {
    lines.push(`${name} has no policy yet (version 0): the next change is built from nothing`);
  } else {
    lines.push(`${name} enforces policy version ${o.version} (${entriesOf(o.base)}), read from it at ${clockText(now, now)}`);
  }
  switch (cache.change) {
    case 'created':
      lines.push(`the copy held here: none before, now version ${o.version}`);
      break;
    case 'replaced':
      lines.push(`the copy held here moved from version ${cache.before ?? 0} to version ${o.version}`);
      break;
    case 'kept':
      lines.push(`the copy held here stays at version ${cache.before ?? 0} (${name} reports an older one: see the warning above)`);
      break;
    case 'none':
      lines.push(`the copy held here already is version ${o.version}: nothing changed`);
      break;
  }
  if (o.pending !== undefined) {
    lines.push(o.pending.outcome === 'installed' ? `the policy version ${o.pending.version} signed here is installed on ${name}` : `the policy version ${o.pending.version} signed here is not the one ${name} holds: it is obsolete (it would be refused as stale-base)`);
  }
  if (ops !== undefined && ops.retained.length > 0) {
    lines.push(`${name} holds ${ops.retained.length} restriction${ops.retained.length === 1 ? '' : 's'} on top of that policy (no whole policy has read them yet): they stay in force; \`machine admin policy ops ${name}\` shows the ones signed here`);
  }
  for (const file of cache.archived) lines.push(`moved aside, not deleted: ${file}`);
  return lines;
}

/** The command: `machine admin policy refresh <machine>`. */
export async function runPolicyRefresh(ctx: CommandContext, prompt: Prompt): Promise<number> {
  const { rest, io, configDir, out, emit } = ctx;
  const epochSeconds = (): number => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const usage = 'usage: machine admin policy refresh <machine> (reads the current policy of that machine, asks the admin passphrase once, changes nothing on the machine)';
  // rest = ['policy', 'refresh', <machine>]
  if (rest[1] !== 'refresh') {
    return usageFail(ctx, problem(`unknown policy subcommand ${JSON.stringify(rest[1] ?? '')}: the subcommands are refresh, ops and reset.`, 'machine admin policy refresh <machine>', usage));
  }
  if (rest[2] === undefined) {
    return usageFail(ctx, problem('`machine admin policy refresh` needs a machine.', 'machine admin policy refresh <machine>', usage));
  }
  if (rest.length > 3) {
    return usageFail(ctx, arityProblem('admin policy refresh', rest[2], undefined, rest[3], usage));
  }
  const trusted = resolveTrustedPeer(ctx, rest[2], { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.refresh);
  if ('exit' in trusted) {
    return trusted.exit;
  }
  const { peer, self } = trusted;
  const target = { uuid: peer.peerId, name: peer.name };
  out.progress(`Asking ${peer.name}...`);
  const result = await refreshPolicyOf(configDir, {
    target,
    selfUuid: self.uuid,
    prompt,
    say: io.stderr,
    now: epochSeconds,
    withSession: (use) => withPeerSession(ctx, trusted, use),
  });
  if (result.kind === 'failed') {
    return out.fail(result.cause, result.fix, EXIT.failure);
  }
  const { outcome } = result;
  for (const warning of outcome.warnings) io.stderr(`${warning}\n`);
  emit({ machine: peer.name, uuid: target.uuid, version: outcome.version, highestSeen: outcome.highestSeen, cache: outcome.cache, ...(outcome.pending === undefined ? {} : { pending: outcome.pending }) }, `${refreshLines(peer.name, outcome, epochSeconds(), result.ops).join('\n')}\n`);
  return EXIT.ok;
}
