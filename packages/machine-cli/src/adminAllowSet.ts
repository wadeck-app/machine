import { existsSync } from 'node:fs';
import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import {
  checkPolicySize,
  nextPolicyBodyMany,
  aliasesToSign,
  effectiveTable,
  parseAliasPick,
  parsePick,
  parseSetView,
  planSetAliases,
  planSetEntries,
  setEntryLifetime,
  shortDigest,
  signPolicy,
  type AdminSetView,
  type LifetimeInput,
  type PolicyEntry,
  type SetEntryPlan,
} from '@wadeck-app/machine-core';
import { adminKeyFile, unlockAdminKey, type Prompt } from './admin.js';
import { writeFileAtomic } from './fsutil.js';
import { adminEditBase, recordSignedPolicy } from './adminAllow.js';
import { entryLine, expansionLines, prunedLines, platformOfShell, buildAllowEntry, renewalLines } from './allowText.js';
import { refuseUnsafePathTokens, unsafeTypedWarnings } from './allowSafety.js';
import { entryLines, setHeaderLines } from './allowSetBlock.js';
import { resolveSetRemote } from './allowSetResolveSend.js';
import { askPeerForRequests, shiftedSets } from './cliRequestsRemote.js';
import { resolveTrustedPeer } from './cliWake.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { makeCommands } from './commands.js';
import { adminMachineUuid, adminRelayAccess, distributePolicy, formatForCli, policyOfflineLine } from './distribute.js';
import { directDeliveryFor } from './directDelivery.js';
import { clockText, relativeText } from './humanTime.js';
import { readMachine } from './identity.js';
import { installPolicy } from './network.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { PromptTimeoutError } from './prompt.js';
import { appVersion } from './version.js';
import type { LocalSetsAnswer } from './allowSetLocal.js';

// `machine admin allow-set <machine> <set-id> (--entries <numbers or ids> | --all-entries | --deny)` (allow-set-request.md, slice 2). The owner reads a set that a caller
// asked for, signs ONE policy for the entries it picks (`nextPolicyBodyMany`: one version, one passphrase, y/N first, the same size check, the same prune of expired
// entries, the same delivery as `machine admin allow`), then the set is marked: the entries it did not pick are declined, a Deny ends the set with the owner's reason.
// A set grants NOTHING: the entries come from the text this machine parsed itself (never a field the target computed), and only the signed policy adds a right (hard rule 4).

const SET_ID = /^[0-9a-f][0-9a-f-]{7,35}$/;
const USAGE = 'usage: machine admin allow-set <machine> <set-id> (--entries <numbers or ids> | --all-entries | --aliases <names>) [--aliases <names>] [--times <n> | --for <duration> | --until <date>] [--out <file>] | machine admin allow-set <machine> <set-id> --deny [--reason <text>]';

type Action = { kind: 'deny' } | { kind: 'entries'; text: string } | { kind: 'all' } | { kind: 'aliases' };

export async function runAllowSet(ctx: CommandContext, prompt: Prompt, ask: (label: string) => Promise<string>): Promise<number> {
  const { args, rest, io, configDir, fail, emit } = ctx;
  const epochSeconds = (): number => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const usage = (message: string): number => fail(`${message}. ${USAGE}`, EXIT.usage);
  const [, reference, setId] = rest;
  if (reference === undefined || setId === undefined) return fail(USAGE, EXIT.usage);
  if (rest.length > 3) return usage(`unexpected argument "${rest[3] as string}"`);
  if (!SET_ID.test(setId)) return usage(`"${setId.slice(0, 40)}" is not a set id: give the first 8 or more characters of the id that \`machine requests ${reference}\` prints (0-9, a-f and -)`);
  const lifetimeGiven = [args.times, args.for, args.until].some((v) => v !== undefined);
  const chosen = [args.entries !== undefined, args.allEntries === true, args.denySet === true].filter(Boolean).length;
  // `--aliases` alone signs definitions with no entry (an alias is allowable like a command); with --entries or --all-entries it adds to them.
  if (chosen > 1 || (chosen === 0 && args.aliasPicks === undefined)) return usage('choose what to do with the set: --entries <numbers or ids> signs those entries, --all-entries signs every entry that can be signed, --aliases <names> signs proposed command aliases (alone or with the entries), --deny refuses the whole set (`machine requests ' + reference + '` lists the entries and aliases with their numbers and names)');
  if (args.denySet === true && args.aliasPicks !== undefined) return usage('--deny refuses the whole set: it signs nothing, so it takes no --aliases');
  const action: Action = args.denySet === true ? { kind: 'deny' } : args.allEntries === true ? { kind: 'all' } : args.entries !== undefined ? { kind: 'entries', text: args.entries } : { kind: 'aliases' };
  if (action.kind === 'deny' && (lifetimeGiven || args.out !== undefined)) return usage('--deny refuses the whole set: it signs nothing, so it takes no lifetime and no --out');
  if (args.reason !== undefined && action.kind !== 'deny') return usage('--reason is the owner\'s answer to the caller of a denied set: it belongs to --deny');
  if (args.out !== undefined && existsSync(args.out) && !args.force) return fail(`${args.out} already exists: choose another file or pass --force to overwrite it`);
  const now = epochSeconds;
  const say = args.json ? io.stderr : io.stdout;

  try {
    if (!existsSync(adminKeyFile(configDir))) {
      return fail(`this machine has no admin key (${adminKeyFile(configDir)} does not exist): run this command on the machine that holds the admin key (\`machine setup <relay>\` creates it)`);
    }
    const base = adminEditBase(configDir, reference, now());
    const { target, toSelf, current, network } = base;
    const allowOptions = { allowLocal: io.allowLoopbackPeers === true, ...(args.address !== undefined ? { address: args.address } : {}) };

    // ----- Deny: restricting, no signature, no passphrase.
    if (action.kind === 'deny') {
      const sent = toSelf ? await resolveLocal(configDir, { id: setId, deny: true, ...(args.reason !== undefined ? { reason: args.reason } : {}) }) : await resolveSetRemote(configDir, reference, { id: setId, deny: true, ...(args.reason !== undefined ? { reason: args.reason } : {}) }, now(), allowOptions);
      if (!sent.ok) return fail(resolveFailure(sent.reason, sent.message, target.name, setId), sent.reason === 'bad-resolve' || sent.reason === 'ambiguous' ? EXIT.usage : EXIT.failure);
      emit({ kind: 'denied', machine: target.name, set: sent.ack.id, name: sent.ack.name, state: sent.ack.state, ...(args.reason !== undefined ? { reason: args.reason } : {}) }, `[ok] denied the set "${sent.ack.name}" (${sent.ack.id.slice(0, 8)}) on ${target.name}: its caller reads "denied"${args.reason !== undefined ? ` with your reason (${JSON.stringify(args.reason)})` : ''} and \`machine batch-allow --wait\` exits 5. Nothing was allowed by it\n`);
      return EXIT.ok;
    }

    if (toSelf && network.policyMode === 'local') {
      throw new Error('this machine manages its own allow list (policy mode local): an admin signature would be refused here. Use `machine policy allow -- <command>` on this machine, or `machine policy delegate` to give the list back to the admin first. Nothing was signed');
    }
    // No admin relay token: the policy goes straight to the target when it can be dialled, else it is signed, recorded and named as offline (relay-free.md section 10).
    const access = toSelf ? undefined : adminRelayAccess(configDir, undefined);

    // ----- Read the set. The target keeps it; reading another machine's sets is a read-only request signed with the admin key (one passphrase, reused to sign below).
    let pair: Awaited<ReturnType<typeof unlockAdminKey>> | undefined;
    let sets: AdminSetView[];
    if (toSelf) {
      sets = await localSets(configDir);
    } else {
      const trusted = resolveTrustedPeer(ctx, reference, { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.peerOnly);
      if ('exit' in trusted) return trusted.exit;
      io.stderr(`Signing a read-only request to read the sets that wait on ${target.name} (nothing is run, nothing is changed). Enter the admin passphrase: it also signs the policy below if you confirm it, Ctrl-C to cancel.\n`);
      pair = await unlockAdminKey(configDir, prompt);
      const asked = await askPeerForRequests(ctx, trusted, pair.privateKeyPkcs8, readMachine(configDir).uuid, 1);
      if (!asked.ok) return fail(`${target.name}: ${asked.error}`, EXIT.failure);
      if (asked.answer.setsError !== undefined) return fail(`${target.name} cannot read its allow sets: ${asked.answer.setsError}`);
      sets = shiftedSets(asked.answer, now());
    }
    const matches = sets.filter((s) => s.id.startsWith(setId));
    if (matches.length !== 1) {
      const waiting = sets.length === 0 ? `no set waits on ${target.name}` : `the sets that wait on ${target.name}: ${sets.map((s) => `${s.id.slice(0, 8)} "${s.name}" from ${s.peerName}`).join('; ')}`;
      return fail(`${matches.length === 0 ? `no set whose id starts with "${setId}" waits on ${target.name}` : `"${setId}" starts ${matches.length} sets on ${target.name}: give more characters`} (${waiting}). \`machine requests ${target.name}\` lists them; a target on a build older than allow sets cannot report any (\`machine cli update\` there), and a set that was withdrawn, denied, decided or expired is not listed any more`, matches.length === 0 ? EXIT.reference : EXIT.usage);
    }
    const view = matches[0] as AdminSetView;

    // ----- What each entry is, against the policy this machine last signed for the target.
    const plan: SetEntryPlan[] = view.entries.flatMap((e) => planSetEntries([e], view.declined, current, now(), platformOfShell(e.shell), view.aliases));
    const picked = pickOf(action, plan);
    if (!picked.ok) return fail(`${picked.message}. Nothing was signed`, EXIT.usage);
    // The aliases the owner picks by name: each must be a definition of the set that can be signed (a typo or a conflict refuses the choice).
    const aliasRows = planSetAliases(view.entries, view.aliases, current);
    const aliasPick = args.aliasPicks === undefined ? { ok: true as const, names: [] as string[] } : parseAliasPick(args.aliasPicks, aliasRows);
    if (!aliasPick.ok) return fail(`${aliasPick.message}. Nothing was signed`, EXIT.usage);
    const chosenPlan = picked.indices.map((i) => plan[i - 1] as SetEntryPlan);
    const flags: LifetimeInput = { ...(args.times !== undefined ? { times: args.times } : {}), ...(args.for !== undefined ? { for: args.for } : {}), ...(args.until !== undefined ? { until: args.until } : {}) };
    const entries: PolicyEntry[] = [];
    // The command aliases of the policy this edit starts from, plus the definitions the picked entries use (#388: proposed by the set, never any other): the entries are
    // built, checked and shown AFTER expansion, and signed in alias form WITH that very table in the SAME body, so what the owner reads is what the target will expand
    // (command-aliases.md section 7). A definition no picked entry uses is not added.
    const defined = aliasesToSign(plan, picked.indices, view.aliases, aliasPick.names);
    const aliases = effectiveTable(current?.aliases, defined);
    let fromHint = 0;
    for (const p of chosenPlan) {
      const life = setEntryLifetime(p, flags);
      if (!life.ok) return fail(life.message, EXIT.usage);
      if (life.source === 'hint') fromHint += 1;
      const source = view.entries.find((e) => e.index === p.index);
      const built = buildAllowEntry(p.text, p.shell, life.input, now(), source?.stdin, aliases);
      refuseUnsafePathTokens(built, aliases);
      entries.push(built);
    }
    const editContext = { target: target.uuid, adminKeyId: base.pin.adminKeyId, now: now(), machineName: target.name };
    const edit = nextPolicyBodyMany(current, editContext, entries, defined);
    if (!edit.changed) {
      say(`every picked entry is already allowed on "${target.name}": nothing to sign\n`);
      return EXIT.ok;
    }
    const { body } = edit;

    // ----- Show it: the set, the picked entries as signed, the difference, the size, the summary. Everything before the question and the passphrase.
    // Definitions signed alone decide nothing about the entries: the set keeps waiting (the owner allows the entries next, after the alias, never before it).
    const left = action.kind === 'aliases' ? [] : plan.filter((p) => p.pickable && !picked.indices.includes(p.index));
    const alreadyAllowed = plan.filter((p) => p.status === 'already-allowed').length;
    say(`${[...setHeaderLines(view, now(), ''), ...plan.flatMap((p) => entryLines(p, '  '))].join('\n')}\n\n`);
    say(
      [
        `Policy for "${target.name}" (${target.uuid}): version ${body.baseVersion} -> ${body.version}`,
        ...edit.addedAliases.flatMap((d) => {
          const by = chosenPlan.filter((p) => p.proposed?.includes(d.name) === true).map((p) => p.index);
          return [`  + alias <@${d.name}> = ${JSON.stringify(d.text)}  (new: proposed by the set, ${by.length === 0 ? 'ticked alone: no entry is signed with it' : `used by ${by.length === 1 ? 'entry' : 'entries'} ${by.join(', ')}`}; it widens nothing by itself)`];
        }),
        ...edit.added.flatMap((e) => [`  + ${entryLine(e, now())}`, ...expansionLines(e, aliases, '      ')]),
        ...renewalLines(edit.renewed, now()),
        ...prunedLines(edit.prunedEntries, now()),
        `  ${body.defaults.length} entr${body.defaults.length === 1 ? 'y' : 'ies'} allowed to every trusted peer after this change; may be applied until ${clockText(body.notAfter, now())} (${relativeText(body.notAfter, now())})`,
        `  from the set "${view.name}" (${shortDigest(view.digest)}) asked by ${view.peerName}: adds ${edit.added.length}, already allowed ${alreadyAllowed}, renews ${edit.renewed.length}${left.length > 0 ? `, declines ${left.length} (entries ${left.map((p) => p.index).join(', ')}, not picked)` : ''}`,
        chosenPlan.length === 0
          ? '  no entry is signed: only the alias definitions above (the entries of the set keep waiting; allow them after this policy is in force)'
          : fromHint > 0
          ? `  lifetime from the manifest for ${fromHint} entr${fromHint === 1 ? 'y' : 'ies'}: asked by the caller, not decided by you (see each line above)${fromHint < chosenPlan.length ? `; chosen by you for the ${chosenPlan.length - fromHint} other` : ''}`
          : '  lifetime chosen by you: it applies to every picked entry',
        '',
      ].join('\n'),
    );
    // The cases a type cannot make safe, read on the expansion, BEFORE the question and the passphrase (as `machine admin allow` does).
    for (const e of entries) for (const warning of unsafeTypedWarnings(e, aliases)) say(warning);
    const size = checkPolicySize(body, target.name);
    say(`  ${size.line}\n`);
    if (size.over) throw new Error(`${size.error as string}. Pick fewer entries (--entries). Nothing was signed`);
    if (size.warning !== undefined) say(`${size.warning}\n`);
    if (size.olderBuildsNote !== undefined) say(`${size.olderBuildsNote}\n`);
    if (body.v === 5) {
      say(`[info] this policy is version 5 (it holds command aliases): "${target.name}" must run a build that knows them, otherwise it refuses the whole document (unknown field "aliases") and keeps its previous list: run \`machine cli update\` there first\n`);
    } else if (body.v === 3) {
      say(`[info] this policy is version 3 (it holds an input declaration): "${target.name}" must run a build that knows it, otherwise it refuses it with "unsupported version 3": run \`machine cli update\` there first\n`);
    } else if (body.v === 2) {
      say(`[info] this policy is version 2 (it holds typed entries or a renewed entry): "${target.name}" must run a build that knows them, otherwise it refuses it with "unsupported version 2": run \`machine cli update\` there first\n`);
    }
    if (!toSelf && current === undefined) {
      say(`[info] no policy signed here for "${target.name}" on record: this assumes it has none (the new policy is version 1, edited from 0). If it already has a policy signed from another machine, it refuses this one with "policy changed, reload": see its version with \`machine status\` there\n`);
    }
    if (edit.peersWithOwnList.includes(view.peer)) {
      say(`[warn] ${view.peerName} has its own list on "${target.name}": the entries signed here do NOT apply to it (they go to the default list). Allow them in its own list with \`machine policy allow --peer\` there\n`);
    } else if (edit.peersWithOwnList.length > 0) {
      say(`[warn] these peers have their own list and are NOT affected by this change: ${edit.peersWithOwnList.map(base.nameOf).join(', ')}\n`);
    }
    if (left.length > 0) {
      say(`[info] the ${left.length} entr${left.length === 1 ? 'y' : 'ies'} you did not pick will be marked declined on ${target.name}: ${view.peerName} reads them declined and the set is decided\n`);
    }

    // ----- y/N, then the passphrase (asked once for another machine: it read the set above).
    let answer: string;
    try {
      answer = await ask(`Allow this on "${target.name}": sign policy version ${body.version} and ${toSelf ? 'install it on this machine' : 'send it'}? [y/N] `);
    } catch (e) {
      if (e instanceof PromptTimeoutError) throw e;
      throw new Error(`no terminal to confirm the policy: run \`machine admin allow-set ${reference} ${setId} ...\` in a terminal window. Nothing was signed`);
    }
    if (!/^\s*(y|yes)\s*$/i.test(answer)) throw new Error('not confirmed: the policy was not confirmed. Nothing was signed or sent');
    if (pair === undefined) {
      say('Enter the admin passphrase to sign this policy, Ctrl-C to cancel.\n');
      pair = await unlockAdminKey(configDir, prompt);
    }
    const signed = signPolicy(body, pair.privateKeyPkcs8);
    recordSignedPolicy(configDir, signed);

    // ----- Delivery, as `machine admin allow` does it.
    let delivery: 'inbox' | 'direct' | 'installed' | 'file' | 'offline' = 'file';
    let failed = false;
    let out = '';
    if (args.out !== undefined) {
      writeFileAtomic(args.out, `${JSON.stringify(signed, null, 2)}\n`, 0o644);
      out += `[ok] signed policy written to ${args.out}\n`;
    }
    if (toSelf) {
      installPolicy(configDir, signed, { now: now() });
      delivery = 'installed';
      out += `[ok] policy version ${body.version} installed on this machine (it is the target): \`machine status\` shows it\n`;
    } else if (access !== undefined) {
      delivery = 'inbox';
      const report = await distributePolicy(signed, { client: access.client, adminPrivateKeyPkcs8: pair.privateKeyPkcs8, adminUuid: adminMachineUuid(configDir), now, configDir, direct: directDeliveryFor(configDir, { now }) });
      const retry = `machine admin distribute --policy ${args.out ?? `<the policy record of ${target.name}>`}`;
      const formatted = formatForCli(report, 'the signed policy', retry, { configDir, detail: ctx.out.detail, deny: { denyPolicy: (body.deny ?? []).length > 0, machine: target.name } });
      failed = formatted.failed;
      out += formatted.out;
      const direct = (report.direct ?? []).some((d) => d.kind === 'policy');
      if (direct) delivery = 'direct';
      const offlineLine = policyOfflineLine(report, body.version, target.name);
      if (offlineLine !== undefined && !formatted.failed) delivery = 'offline';
      if (formatted.failed) out += formatted.err;
      else if (offlineLine !== undefined) out += offlineLine;
      else if (direct) out += `[ok] policy version ${body.version} is in force on "${target.name}" now.\n`;
      else out += `[ok] policy version ${body.version} is in the relay inbox of "${target.name}": its daemon installs it at its next inbox poll (within 60 s, or 5 s while it holds a request; the daemon must run there: \`machine startup enable\`).\n`;
    }
    say(out);

    // ----- The mark: the entries that were not picked are declined (restricting; the policy above is what allows). A failure here is loud: the policy IS signed.
    let marked = false;
    let markNote = '';
    if (left.length > 0 && !failed) {
      const declined = left.map((p) => p.index);
      const sent = toSelf ? await resolveLocal(configDir, { id: view.id, declined }) : await resolveSetRemote(configDir, reference, { id: view.id, declined }, now(), allowOptions);
      if (sent.ok) {
        marked = true;
        markNote = `entries ${declined.join(', ')}`;
        say(`[ok] marked declined on ${target.name}: ${markNote} (${view.peerName} reads them declined)\n`);
      } else {
        io.stderr(`[fail] the policy is signed (version ${body.version}) but the set could not be marked on ${target.name}: ${resolveFailure(sent.reason, sent.message, target.name, view.id)}. The entries you picked are allowed once the policy is installed; the others still wait in the set until it expires (or: \`machine admin allow-set ${reference} ${view.id.slice(0, 8)} --deny\` once this is fixed)\n`);
        emit({ kind: 'signed', uuid: target.uuid, name: target.name, version: body.version, delivery, failed, set: view.id, marked: false, declined, error: sent.message }, '');
        return EXIT.failure;
      }
    }
    emit({ kind: 'signed', uuid: target.uuid, name: target.name, version: body.version, delivery, failed, set: view.id, picked: picked.indices, marked, ...(marked ? { declined: left.map((p) => p.index) } : {}) }, '');
    return failed ? EXIT.failure : EXIT.ok;
  } catch (e) {
    if (e instanceof UnresolvedReferenceError) return fail(e.message, EXIT.reference);
    throw e;
  }
}

/** The pick of the action over the plan: `--entries` is parsed (and refused with the cause), `--all-entries` is every entry that can be signed. */
function pickOf(action: Action, plan: SetEntryPlan[]): { ok: true; indices: number[] } | { ok: false; message: string } {
  if (action.kind === 'entries') return parsePick(action.text, plan);
  if (action.kind === 'aliases') return { ok: true, indices: [] };
  const indices = plan.filter((p) => p.pickable).map((p) => p.index);
  if (indices.length === 0) return { ok: false, message: `nothing in this set can be signed: ${plan.map((p) => `${p.index} ${p.status}${p.status === 'refused' && p.note !== undefined ? ` (${p.note})` : ''}`).join(', ')}` };
  return { ok: true, indices };
}

/** The sets this machine holds for itself, read by the daemon when it runs (it owns the file lock order and the audit chain), in-process otherwise. */
async function localSets(configDir: string): Promise<AdminSetView[]> {
  const answer = await localCommand(configDir, { op: 'open' });
  if (!answer.ok || answer.op !== 'open') throw new Error(answer.ok ? 'unexpected answer' : answer.message);
  return answer.sets.flatMap((v) => {
    const parsed = parseSetView(v);
    if (parsed === undefined) throw new Error('this machine holds a set it cannot read: delete <configDir>/allow-sets.json, the callers send their manifest again');
    return [parsed];
  });
}

async function localCommand(configDir: string, payload: unknown): Promise<LocalSetsAnswer> {
  const client = createDaemonClient({ configDir, commands: makeCommands(configDir, appVersion) });
  return (await client.send('allowSetLocal', payload)) as LocalSetsAnswer;
}

async function resolveLocal(configDir: string, input: { id: string; declined?: number[]; deny?: boolean; reason?: string }): Promise<{ ok: true; ack: Extract<LocalSetsAnswer, { op: 'resolve' }>['ack'] } | { ok: false; reason: string; message: string }> {
  const answer = await localCommand(configDir, { op: 'resolve', ...input });
  if (!answer.ok) return answer;
  if (answer.op !== 'resolve') return { ok: false, reason: 'unexpected-answer', message: 'unexpected answer of the daemon' };
  return { ok: true, ack: answer.ack };
}

/** The sentence for a refused resolve: the cause of the target, and the fix when it is known. */
function resolveFailure(reason: string, message: string, machine: string, setId: string): string {
  const fix = reason === 'not-a-recipient' || reason === 'recipients-unreadable' ? '' : reason === 'unknown-set' || reason === 'set-closed' ? ` (\`machine requests ${machine}\` lists the sets that wait)` : '';
  return `${machine}: ${message}${fix}${reason === 'not-a-recipient' ? ` [set ${setId.slice(0, 8)}]` : ''}`;
}
