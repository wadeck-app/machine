import { summarizePolicyChange, type AdminPolicyDelivery, type AdminPolicySignedReport, type Json, type PolicyBody, type SignedPolicy } from '@wadeck-app/machine-core';
import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import type { CommandContext } from './cliTypes.js';
import { makeCommands } from './commands.js';
import type { DistributionReport } from './distribute.js';
import { appVersion } from './version.js';

// The CLI side of the audit line of a signed policy (MACH-149): a command that signs a policy (`admin allow`, `block`, `allow-set`, `cmd-alias`, `sign-policy`) leaves the same
// `admin-policy-signed` line as the page (MACH-143). The report goes to the RUNNING daemon (the one writer that holds the chain head) or is appended in-process when none runs,
// like keyCopyAuditVia. A line that cannot be written is a sentence for the person (never silent, never undone: the policy IS signed).

/** Sends one report; resolves with a sentence when the line was NOT written, undefined when it was. */
export type PolicyAuditWriter = (report: AdminPolicySignedReport) => Promise<string | undefined>;

export interface SignedPolicyAudit {
  signed: SignedPolicy;
  /** The policy it was edited from (undefined: none on record, everything is new). */
  previous: PolicyBody | undefined;
  target: { uuid: string; name: string };
  delivery: AdminPolicyDelivery;
  /** Why the delivery went offline, to the inbox after a failed direct attempt, or failed. */
  cause?: string;
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The delivery word of the audit line, from what the distribution did (a policy for this machine never reaches a distribution). */
export function deliveryFromReport(report: DistributionReport, o: { failed: boolean; toSelf: boolean; errText: string }): { delivery: AdminPolicyDelivery; cause?: string } {
  if (o.toSelf) {
    return { delivery: 'installed' };
  }
  if (o.failed) {
    return { delivery: 'failed', cause: oneLine(o.errText) };
  }
  const direct = (report.direct ?? []).find((d) => d.kind === 'policy');
  if (direct !== undefined) {
    return { delivery: direct.handedOver === true ? 'handed-over' : 'acknowledged' };
  }
  const offline = (report.offline ?? []).find((d) => d.kind === 'policy');
  if (offline !== undefined) {
    return { delivery: 'offline', cause: oneLine(offline.cause) };
  }
  const fallback = (report.fallbacks ?? []).find((d) => d.kind === 'policy');
  return { delivery: 'inbox', ...(fallback !== undefined ? { cause: oneLine(fallback.cause) } : {}) };
}

/** The report of a signed policy: counts against the policy it was edited from, words for the delivery. No entry is quoted. */
export function policySignedReport(i: SignedPolicyAudit): AdminPolicySignedReport {
  return {
    via: 'cli',
    target: i.target.uuid,
    targetName: i.target.name,
    version: i.signed.body.version,
    baseVersion: i.signed.body.baseVersion,
    change: summarizePolicyChange(i.previous, i.signed.body),
    delivery: i.delivery,
    ...(i.cause !== undefined && i.cause !== '' ? { cause: i.cause } : {}),
  };
}

/** Writes the audit line of a signed policy. Resolves with the warning (cause and Fix) when it could not be written, undefined otherwise. Never throws. */
export async function auditSignedPolicy(i: SignedPolicyAudit, write: PolicyAuditWriter): Promise<string | undefined> {
  try {
    return await write(policySignedReport(i));
  } catch (e) {
    return `the policy of "${i.target.name}" is signed (version ${i.signed.body.version}) but its audit line could not be written: ${(e as Error).message}. Fix the audit log of this machine (disk, permissions): this version is not in the history`;
  }
}

/** The writer of the commands: the running daemon, or this process when none runs. */
export function policyAuditVia(ctx: Pick<CommandContext, 'configDir'>): PolicyAuditWriter {
  return async (report) => {
    try {
      const client = createDaemonClient({ configDir: ctx.configDir, commands: makeCommands(ctx.configDir, appVersion) });
      const answer = (await (client as unknown as { send(command: string, payload?: unknown): Promise<unknown> }).send('adminPolicySignedAudit', report as unknown as Json)) as { ok?: boolean; message?: string };
      return answer.ok === true ? undefined : (answer.message ?? 'the daemon refused the audit line of the signed policy');
    } catch (e) {
      const hint = /Unknown command/.test((e as Error).message) ? ': the running daemon is older than this CLI, run `machine cli update` and restart it' : '';
      return `the policy of "${report.targetName}" is signed (version ${report.version}) but its audit line could not be written: ${(e as Error).message}${hint}. Fix the audit log of this machine (disk, permissions): this version is not in the history`;
    }
  };
}
