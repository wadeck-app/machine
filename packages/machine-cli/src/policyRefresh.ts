import type { SignedPolicy } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { adminKeyFile, readAdminPin, type Prompt } from './admin.js';
import { existsSync } from 'node:fs';
import { clockText } from './humanTime.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { fetchVerifiedBase, type FetchedBaseOutcome } from './policyBase.js';
import { readPolicyOnPeer } from './policyReadRemote.js';
import { withPeerSession } from './cliRequestsRemote.js';
import { resolveTrustedPeer } from './cliWake.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

// `machine admin policy refresh <machine>` (policy-read-from-target.md, section 3): reads the CURRENT policy of a machine from that machine, verifies it and makes it
// the copy held here (the old one is moved aside, never deleted). Read-only on the target; it signs nothing but the read request. It is the explicit repair of a copy
// that fell behind (a machine at version 55, a record at 4) and the way to check where a machine stands.

/** Connects to the target (wake included) and runs `use` on the session; the real one is `withPeerSession`. Injected in tests. */
export type SessionRunner = <T>(use: (session: PeerSession) => Promise<T>) => Promise<{ ok: true; value: T } | { ok: false; error: string }>;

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
  | { kind: 'refreshed'; outcome: Extract<FetchedBaseOutcome, { ok: true }> }
  | { kind: 'failed'; reason: string; cause: string; fix: string };

/** The next step when the target cannot be reached: said before the passphrase, nothing was asked or signed. */
export const unreachableFix = (name: string): string => `start ${name} (if a wake address is configured for it, \`machine wake ${name}\` wakes it), then run the command again. Nothing was signed`;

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
  if (!probe.ok) return { kind: 'failed', reason: 'unreachable', cause: `${i.target.name} cannot be reached (${probe.error}): its policy is read from it before any change`, fix: unreachableFix(i.target.name) };

  const pair = await unlockAdminKeyRetry(configDir, i.prompt, asLines(i.say));
  const outcome = await fetchVerifiedBase(configDir, {
    target: i.target,
    adminPublicKey: pin.adminPublicKey,
    now: i.now(),
    read: async () => {
      const read = await i.withSession((session) => readPolicyOnPeer(session, { adminPrivateKeyPkcs8: pair.privateKeyPkcs8, source: i.selfUuid, target: i.target.uuid, now: i.now() }));
      return read.ok ? read.value : { ok: false, reason: 'unreachable', message: `${read.error}. ${unreachableFix(i.target.name)}` };
    },
  });
  if (!outcome.ok) return { kind: 'failed', reason: outcome.reason, cause: outcome.cause, fix: outcome.fix };
  return { kind: 'refreshed', outcome };
}

const entriesOf = (doc: SignedPolicy | undefined): string => {
  if (doc === undefined) return 'nothing allowed';
  const own = Object.keys(doc.body.peers).length;
  return `${doc.body.defaults.length} default entr${doc.body.defaults.length === 1 ? 'y' : 'ies'}${own > 0 ? `, ${own} peer list${own === 1 ? '' : 's'}` : ''}`;
};

/** What the person reads: where the machine stands, what changed in the copy held here, what was moved aside. */
export function refreshLines(name: string, o: Extract<FetchedBaseOutcome, { ok: true }>, now: number): string[] {
  const lines: string[] = [];
  const { cache } = o;
  if (o.version === 0) lines.push(`${name} has no policy yet (version 0): the next change is built from nothing`);
  else lines.push(`${name} enforces policy version ${o.version} (${entriesOf(o.base)}), read from it at ${clockText(now, now)}`);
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
  for (const file of cache.archived) lines.push(`moved aside, not deleted: ${file}`);
  return lines;
}

/** The command: `machine admin policy refresh <machine>`. */
export async function runPolicyRefresh(ctx: CommandContext, prompt: Prompt): Promise<number> {
  const { rest, io, configDir, out, emit } = ctx;
  const epochSeconds = (): number => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const usage = 'usage: machine admin policy refresh <machine> (reads the current policy of that machine, asks the admin passphrase once, changes nothing on the machine)';
  // rest = ['policy', 'refresh', <machine>]
  if (rest[1] !== 'refresh') return usageFail(ctx, problem(`unknown policy subcommand ${JSON.stringify(rest[1] ?? '')}.`, 'machine admin policy refresh <machine>', usage));
  if (rest[2] === undefined) return usageFail(ctx, problem('`machine admin policy refresh` needs a machine.', 'machine admin policy refresh <machine>', usage));
  if (rest.length > 3) return usageFail(ctx, arityProblem('admin policy refresh', rest[2], undefined, rest[3], usage));
  const trusted = resolveTrustedPeer(ctx, rest[2], { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.refresh);
  if ('exit' in trusted) return trusted.exit;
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
  if (result.kind === 'failed') return out.fail(result.cause, result.fix, EXIT.failure);
  const { outcome } = result;
  for (const warning of outcome.warnings) io.stderr(`${warning}\n`);
  emit({ machine: peer.name, uuid: target.uuid, version: outcome.version, highestSeen: outcome.highestSeen, cache: outcome.cache, ...(outcome.pending === undefined ? {} : { pending: outcome.pending }) }, `${refreshLines(peer.name, outcome, epochSeconds()).join('\n')}\n`);
  return EXIT.ok;
}
