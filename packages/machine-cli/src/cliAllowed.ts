import { problemLine } from './problemLine.js';
import { join } from 'node:path';
import { readAdminPin } from './admin.js';
import { pendingNotice, takeRecordNotices } from './policyRecord.js';
import { blockedList, commandAliasView, entryKey, resolveMachineRef, type PolicyBody, type PolicyEntry, getErrorMessage } from '@wadeck-app/machine-core';
import { FileUsageStore } from './stores.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { blockedSection } from './blockText.js';
import { aliasListLines } from './cmdAliasText.js';
import { allowedByShell, recordedPolicy, REMOTE_VIEW_LINE } from './allowedView.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { NotInitializedError } from './errors.js';
import { clockText, relativeText } from './humanTime.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { listOps } from './opOutbox.js';
import { networkAliasMap } from './aliasesStore.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

// `machine allowed <machine>` (decision 71): what a machine allows, read-only (no passphrase, no question, nothing sent, nothing written).
// A peer: the last policy signed on THIS machine (the one `machine admin allow` records), because the target never sends its list (T-03: a
// compromised peer must not learn the allow list of the others). This machine: the installed policy and its mode.

const epochSecondsOf = (ctx: CommandContext): number => Math.floor((ctx.io.now?.() ?? new Date()).getTime() / 1000);

/** The allows signed HERE as ops for a machine (MACH-239): not part of a signed policy, so listed apart, with the date that orders them. The state is the machine's to report. */
function signedAllowLines(configDir: string, uuid: string, name: string, now: number): string[] {
  const rows = listOps(configDir, uuid).filter((op) => op.body.v === 2).flatMap((op) => op.body.items.filter((i) => i.action === 'put' && i.list !== 'deny').map((i) => `  ${i.shell}  ${JSON.stringify(i.text)}  (signed ${clockText(op.body.issuedAt, now)}, op ${op.body.id.slice(0, 8)})`));
  return rows.length === 0 ? [] : [`Allows signed here as ops for "${name}" (no read of it; the latest write on a command wins on the machine; \`machine admin policy ops ${name}\` asks what it reports):`, ...rows];
}

const USAGE = 'usage: machine allowed <machine>   (name, alias, uuid or unique uuid prefix; read-only)';

/** `counters`: the call counters of THIS machine (only known on the target), absent for a policy signed here for another machine. */
function peerBlocks(body: PolicyBody, nameOf: (uuid: string) => string, now: number, counters?: { count(key: string): number }): string[] {
  const usedIn = (scope: string) => (counters === undefined ? undefined : (e: PolicyEntry): number | undefined => (e.limits?.maxCalls === undefined ? undefined : counters.count(entryKey(scope, e))));
  const lines = ['  by default, for every trusted peer without a list of its own:', ...allowedByShell(body.defaults, '    ', now, usedIn('default'), body.aliases)];
  for (const [peer, entries] of Object.entries(body.peers)) lines.push(`  only for ${nameOf(peer)} (own list, it replaces the default):`, ...allowedByShell(entries, '    ', now, usedIn(peer), body.aliases));
  // The blocks win over every list above: shown after them, read-only (deny-list.md, section 5).
  lines.push(...blockedSection(body, '  '));
  // The command aliases the entries above are written with, in full (command-aliases.md section 5); nothing is shown for a policy without any.
  if ((body.aliases ?? []).length > 0) {
    lines.push('  Command aliases:', ...aliasListLines(commandAliasView(body), '    '));
  }
  return lines;
}

export function runAllowed(ctx: CommandContext): number {
  const { args, rest, io, configDir, fail, emit } = ctx;
  const ref = rest[0];
  if (ref === undefined || rest.length > 1) {
    return usageFail(ctx, arityProblem('allowed', ref === undefined ? '<machine>' : ref, ref === undefined ? 'a machine' : undefined, rest[1], USAGE));
  }
  try {
    const now = epochSecondsOf(ctx);
    const self = readMachine(configDir);
    const network = loadNetwork(configDir, now);
    const everyone = [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()];
    const resolved = resolveMachineRef(ref, everyone, networkAliasMap(configDir));
    if (!resolved.ok) {
      return fail(resolved.message, EXIT.reference);
    }
    const target = everyone.find((m) => m.uuid === resolved.uuid) as { uuid: string; name: string };
    const nameOf = (uuid: string): string => everyone.find((m) => m.uuid === uuid)?.name ?? uuid;

    if (target.uuid === self.uuid) {
      for (const problem of network.problems) io.stderr(`${problemLine(problem)}\n`);
      const body = network.policy;
      if (args.json) {
        emit({ uuid: target.uuid, name: target.name, source: 'installed', mode: network.policyMode, version: body?.version ?? 0, defaults: body?.defaults ?? [], peers: body?.peers ?? {}, blocked: body === undefined ? [] : blockedList(body), ...(body === undefined || (body.aliases ?? []).length === 0 ? {} : { aliases: commandAliasView(body) }) }, '');
        return EXIT.ok;
      }
      if (body === undefined) {
        io.stdout(`Nothing is allowed on this machine "${target.name}" (mode ${network.policyMode}): no policy is installed, so every command is refused. ${network.policyMode === 'local' ? 'Allow one with `machine policy allow -- <command>`' : 'The admin allows one with `machine admin allow ' + target.name + ' -- <command>`'}\n`);
        return EXIT.ok;
      }
      // The counters live on this machine: a limited entry shows the calls left. A counter file that cannot be read is said, never skipped.
      let counters: FileUsageStore | undefined;
      try {
        counters = new FileUsageStore(join(configDir, 'usage.json'));
      } catch (e) {
        io.stderr(`[warn] ${(e as Error).message}; the calls left are not shown\n`);
      }
      io.stdout(`${[`Allowed on this machine "${target.name}" (installed policy version ${body.version}, mode ${network.policyMode}):`, ...peerBlocks(body, nameOf, now, counters)].join('\n')}\n`);
      return EXIT.ok;
    }

    const record = recordedPolicy(configDir, target.uuid);
    // A signed policy that the target never acknowledged is NOT in force and is not shown as allowed: one line says so (stdout, or stderr with --json).
    const pendingLine = pendingNotice(configDir, target.uuid, target.name, readAdminPin(configDir).adminPublicKey, record);
    const notes = [...takeRecordNotices(), ...(pendingLine === undefined ? [] : [pendingLine])];
    for (const n of notes) (args.json ? io.stderr : io.stdout)(`${n}\n`);
    if (args.json) {
      emit({ uuid: target.uuid, name: target.name, source: 'signed-here', version: record?.body.version ?? 0, issuedAt: record?.body.issuedAt ?? null, defaults: record?.body.defaults ?? [], peers: record?.body.peers ?? {}, blocked: record === undefined ? [] : blockedList(record.body), ...(record === undefined || (record.body.aliases ?? []).length === 0 ? {} : { aliases: commandAliasView(record.body) }) }, '');
      return EXIT.ok;
    }
    if (record === undefined) {
      io.stdout(`No policy was signed on this machine for "${target.name}": nothing is known here about what it allows (only policies signed on this machine are on record).\n${[...signedAllowLines(configDir, target.uuid, target.name, now), REMOTE_VIEW_LINE(target.name)].join("\n")}\n`);
      return EXIT.ok;
    }
    const { body } = record;
    io.stdout(`${[`Allowed on "${target.name}" per the policy signed here (version ${body.version}, signed ${clockText(body.issuedAt, now)} (${relativeText(body.issuedAt, now)})):`, ...peerBlocks(body, nameOf, now), ...signedAllowLines(configDir, target.uuid, target.name, now), REMOTE_VIEW_LINE(target.name)].join('\n')}\n`);
    return EXIT.ok;
  } catch (e) {
    if (e instanceof UnresolvedReferenceError) {
      return fail(getErrorMessage(e), EXIT.reference);
    }
    if (e instanceof NotInitializedError) {
      return fail(getErrorMessage(e));
    }
    // A policy record that cannot be read names its file and the fix (readPolicyRecord): shown as the failure of this command, never as "no policy".
    return fail((e as Error).message);
  }
}
