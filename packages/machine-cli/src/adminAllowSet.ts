import { msysGuard } from './msysGuard.js';
import { existsSync } from 'node:fs';
import {
  checkPolicySize,
  nextPolicyBodyMany,
  aliasesToSign,
  effectiveTable,
  parseAliasPick,
  pickSetEntries,
  planSetAliases,
  planSetEntries,
  setEntryLifetime,
  signPolicy,
  type AdminSetView,
  type LifetimeInput,
  type PolicyEntry,
  type SetEntryPlan,
} from '@wadeck-app/machine-core';
import { adminKeyFile, type Prompt } from './admin.js';
import { localSets, resolveFailure, resolveLocal } from './allowSetLocalClient.js';
import { confirmYes, ConfirmRefusedError } from './confirmYes.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { policyAuditVia } from './policyAuditCli.js';
import { sendSignedPolicy } from './policySend.js';
import { adminEditBase, policyPendingFile } from './adminAllow.js';
import { prepareEditBase, type PreparedBase } from './editBase.js';
import { guardAdminTarget } from './adminTargetGuard.js';
import { platformOfShell, buildAllowEntry } from './allowText.js';
import { refuseUnsafePathTokens, unsafeTypedWarnings } from './allowSafety.js';
import { setReviewScreen } from './allowSetReview.js';
import { resolveSetRemote } from './allowSetResolveSend.js';
import { askPeerForRequests, shiftedSets, withPeerSession } from './cliRequestsRemote.js';
import { resolveTrustedPeer } from './cliWake.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { adminRelayAccess } from './distribute.js';
import { clockText, relativeText } from './humanTime.js';
import { readMachine } from './identity.js';
import { installPolicy } from './network.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { PromptTimeoutError } from './prompt.js';
import { parseAddress } from '@wadeck-app/machine-core';
import { arityProblem, invalidAddressProblem, problem, usageFail } from './usageFail.js';

// `machine admin allow-set <machine> <set-id> (--entries <numbers or ids> | --all-entries | --deny)` (allow-set-request.md, slice 2). The owner reads a set that a caller
// asked for, signs ONE policy for the entries it picks (`nextPolicyBodyMany`: one version, one passphrase, y/N first, the same size check, the same prune of expired
// entries, the same delivery as `machine admin allow`), then the set is marked: the entries it did not pick are declined, a Deny ends the set with the owner's reason.
// A set grants NOTHING: the entries come from the text this machine parsed itself (never a field the target computed), and only the signed policy adds a right (hard rule 4).

const SET_ID = /^[0-9a-f][0-9a-f-]{7,35}$/;
const DETAIL = 'usage: machine admin allow-set <machine> <set-id> (--entries <numbers or ids> | --all-entries | --aliases <names>) [--aliases <names>] [--times <n> | --for <duration> | --until <date>] [--out <file>] | machine admin allow-set <machine> <set-id> --deny [--reason <text>]';

type Action = { kind: 'deny' } | { kind: 'entries'; text: string } | { kind: 'all' } | { kind: 'aliases' };

export async function runAllowSet(ctx: CommandContext, prompt: Prompt, ask: (label: string) => Promise<string>): Promise<number> {
  const { args, rest, io, configDir, fail, emit } = ctx;
  const epochSeconds = (): number => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const [, reference, setId] = rest;
  const here = `${reference ?? '<machine>'} ${setId ?? '<set-id>'}`;
  const bad = (cause: string, fix: string, extra?: string): number => usageFail(ctx, problem(cause, fix, extra === undefined ? DETAIL : `${DETAIL} (${extra})`));
  if (reference === undefined || setId === undefined) {
    return usageFail(ctx, arityProblem('admin allow-set', `${here} --entries <numbers or ids>`, 'a machine and a set id', undefined, DETAIL));
  }
  if (rest.length > 3) {
    return usageFail(ctx, arityProblem('admin allow-set', `${here} --entries <numbers or ids>`, undefined, rest[3] as string, DETAIL));
  }
  if (!SET_ID.test(setId)) {
    return bad(`"${setId.slice(0, 40)}" is not a set id.`, `machine requests ${reference}`, 'give the first 8 or more characters of the id that `machine requests` prints: 0-9, a-f and -');
  }
  const lifetimeGiven = [args.times, args.for, args.until].some((v) => v !== undefined);
  const chosen = [args.entries !== undefined, args.allEntries === true, args.denySet === true].filter(Boolean).length;
  // `--aliases` alone signs definitions with no entry (an alias is allowable like a command); with --entries or --all-entries it adds to them.
  if (chosen > 1 || (chosen === 0 && args.aliasPicks === undefined)) {
    return bad('choose what to do with the set: --entries, --all-entries, --aliases or --deny.', `machine admin allow-set ${here} --entries <numbers or ids>`, `--entries <numbers or ids> signs those entries, --all-entries signs every entry that can be signed, --aliases <names> signs proposed command aliases (alone or with the entries), --deny refuses the whole set; \`machine requests ${reference}\` lists the entries and aliases with their numbers and names`);
  }
  if (args.denySet === true && args.aliasPicks !== undefined) {
    return bad('--deny signs nothing, so it takes no --aliases.', `machine admin allow-set ${here} --deny`);
  }
  const action: Action = args.denySet === true ? { kind: 'deny' } : args.allEntries === true ? { kind: 'all' } : args.entries !== undefined ? { kind: 'entries', text: args.entries } : { kind: 'aliases' };
  if (action.kind === 'deny' && (lifetimeGiven || args.out !== undefined)) {
    return bad('--deny signs nothing, so it takes no lifetime and no --out.', `machine admin allow-set ${here} --deny`);
  }
  if (args.reason !== undefined && action.kind !== 'deny') {
    return bad('--reason belongs to --deny.', `machine admin allow-set ${here} --deny --reason "<text>"`, 'the reason is the owner\'s answer to the caller of a denied set');
  }
  if (args.address !== undefined && !parseAddress(args.address)) {
    return usageFail(ctx, invalidAddressProblem(args.address, `machine admin allow-set ${here}`, args.denySet === true ? '--deny' : '--entries <numbers or ids>'));
  }
  if (args.out !== undefined && existsSync(args.out) && !args.force) {
    return fail(`${args.out} already exists: choose another file or pass --force to overwrite it`);
  }
  const now = epochSeconds;
  const say = args.json ? io.stderr : io.stdout;

  try {
    if (!existsSync(adminKeyFile(configDir))) {
      return fail(`this machine has no admin key (${adminKeyFile(configDir)} does not exist): run this command on the machine that holds the admin key (\`machine setup <relay>\` creates it)`);
    }
    const base = adminEditBase(configDir, reference, now(), { deferRemote: true });
    const { target, toSelf, network } = base;
    let { current } = base;
    let prepared: PreparedBase | undefined;
    const allowOptions = { allowLocal: io.allowLoopbackPeers === true, ...(args.address !== undefined ? { address: args.address } : {}) };

    // ----- Deny: restricting, no signature, no passphrase.
    if (action.kind === 'deny') {
      const sent = toSelf ? await resolveLocal(configDir, { id: setId, deny: true, ...(args.reason !== undefined ? { reason: args.reason } : {}) }) : await resolveSetRemote(configDir, reference, { id: setId, deny: true, ...(args.reason !== undefined ? { reason: args.reason } : {}) }, now(), allowOptions);
      if (!sent.ok) {
        if (sent.reason === 'bad-resolve' || sent.reason === 'ambiguous') {
          return bad(`${target.name}: ${sent.message.replace(/\.?$/, '.')}`, `machine requests ${target.name}`, 'it lists the sets that wait, with their ids');
        }
        return fail(resolveFailure(sent.reason, sent.message, target.name, setId), EXIT.failure);
      }
      emit({ kind: 'denied', machine: target.name, set: sent.ack.id, name: sent.ack.name, state: sent.ack.state, ...(args.reason !== undefined ? { reason: args.reason } : {}) }, `[ok] denied the set "${sent.ack.name}" (${sent.ack.id.slice(0, 8)}) on ${target.name}: its caller reads "denied"${args.reason !== undefined ? ` with your reason (${JSON.stringify(args.reason)})` : ''} and \`machine batch-allow --wait\` exits 5. Nothing was allowed by it\n`);
      return EXIT.ok;
    }

    if (toSelf && network.policyMode === 'local') {
      throw new Error(`this machine manages its own allow list (policy mode local): an admin signature would be refused here. Decide the set on this machine with \`machine policy allow-set ${setId} --entries <numbers> | --all-entries\` (or refuse it with \`machine policy deny-set ${setId}\`), or run \`machine policy delegate\` to give the list back to the admin first. Nothing was signed`);
    }
    // MACH-168 (b): a target remembered as local is refused here, before the passphrase; an unknown one is a warning (the answer read below settles it before anything is signed).
    guardAdminTarget({ configDir, target, toSelf, command: 'machine admin allow-set', local: `\`machine policy allow-set ${setId} --entries <numbers> | --all-entries\``, now: now(), warn: io.stderr });
    // No admin relay token: the policy goes straight to the target when it can be dialled, else it is signed, recorded and named as offline (relay-free.md section 10).
    const access = toSelf ? undefined : adminRelayAccess(configDir, undefined);

    // ----- Read the set. The target keeps it; reading another machine's sets is a read-only request signed with the admin key (one passphrase, reused to sign below).
    let pair: Awaited<ReturnType<typeof unlockAdminKeyRetry>> | undefined;
    let sets: AdminSetView[];
    if (toSelf) {
      sets = await localSets(configDir);
    } else {
      const trusted = resolveTrustedPeer(ctx, reference, { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.peerOnly);
      if ('exit' in trusted) {
        return trusted.exit;
      }
      io.stderr(`Reading the sets that wait on ${target.name} (nothing is run or changed): the admin passphrase also signs the policy below.\n`);
      pair = await unlockAdminKeyRetry(configDir, prompt, asLines(io.stderr));
      const asked = await askPeerForRequests(ctx, trusted, pair.privateKeyPkcs8, readMachine(configDir).uuid, 1);
      if (!asked.ok) {
        return fail(`${target.name}: ${asked.error}`, EXIT.failure);
      }
      // What the peer has just said wins over the record: a machine in mode local refuses the policy, the passphrase of the read above is the only one spent.
      guardAdminTarget({ configDir, target, toSelf, command: 'machine admin allow-set', local: `\`machine policy allow-set ${setId} --entries <numbers> | --all-entries\``, now: now(), warn: io.stderr, fresh: asked.answer.policyMode });
      if (asked.answer.setsError !== undefined) {
        return fail(`${target.name} cannot read its allow sets: ${asked.answer.setsError}`);
      }
      sets = shiftedSets(asked.answer, now());
      // The base of the change is the policy the machine enforces NOW, read with the same unlocked key (it answered the read above, so it is reached); if only that read is impossible
      // (an older build) the person chooses, explicitly, to sign on the last verified copy.
      prepared = await prepareEditBase(configDir, { pin: base.pin, target }, { withSession: (use) => withPeerSession(ctx, trusted, use), prompt, ask, say: io.stderr, detail: ctx.out.detail, now, pair, reached: true });
      current = prepared.current;
    }
    const matches = sets.filter((s) => s.id.startsWith(setId));
    if (matches.length !== 1) {
      const waiting = sets.length === 0 ? `no set waits on ${target.name}` : `the sets that wait on ${target.name}: ${sets.map((s) => `${s.id.slice(0, 8)} "${s.name}" from ${s.peerName}`).join('; ')}`;
      ctx.out.detail(`${waiting}. \`machine requests ${target.name}\` lists them; a target on a build older than allow sets cannot report any (\`machine cli update\` there), and a set that was withdrawn, denied, decided or expired is not listed any more`);
      return ctx.out.fail(matches.length === 0 ? `no set whose id starts with "${setId}" waits on ${target.name}.` : `"${setId}" starts ${matches.length} sets on ${target.name}: give more characters.`, `machine requests ${target.name}`, matches.length === 0 ? EXIT.reference : EXIT.usage);
    }
    const view = matches[0] as AdminSetView;

    // ----- What each entry is, against the policy this machine last signed for the target.
    const plan: SetEntryPlan[] = view.entries.flatMap((e) => planSetEntries([e], view.declined, current, now(), platformOfShell(e.shell), view.aliases));
    const picked = pickSetEntries(action, plan);
    if (!picked.ok) {
      return bad(`${picked.message}. Nothing was signed.`, `machine admin allow-set ${here} --entries <numbers or ids>`);
    }
    // The aliases the owner picks by name: each must be a definition of the set that can be signed (a typo or a conflict refuses the choice).
    const aliasRows = planSetAliases(view.entries, view.aliases, current);
    const aliasPick = args.aliasPicks === undefined ? { ok: true as const, names: [] as string[] } : parseAliasPick(args.aliasPicks, aliasRows);
    if (!aliasPick.ok) {
      return bad(`${aliasPick.message}. Nothing was signed.`, `machine admin allow-set ${here} --aliases <names>`);
    }
    const chosenPlan = picked.indices.map((i) => plan[i - 1] as SetEntryPlan);
    const flags: LifetimeInput = { ...(args.times !== undefined ? { times: args.times } : {}), ...(args.for !== undefined ? { for: args.for } : {}), ...(args.until !== undefined ? { until: args.until } : {}) };
    const entries: PolicyEntry[] = [];
    // The command aliases of the policy this edit starts from, plus the definitions the picked entries use (#388: proposed by the set, never any other): the entries are
    // built, checked and shown AFTER expansion, and signed in alias form WITH that very table in the SAME body, so what the owner reads is what the target will expand
    // (command-aliases.md section 7). A definition no picked entry uses is not added.
    const defined = aliasesToSign(plan, picked.indices, view.aliases, aliasPick.names);
    const aliases = effectiveTable(current?.aliases, defined);
    let fromHint = 0;
    // Git Bash rewrote a "/path" before the set was made: refused before anything is built, shown or asked, unless --allow-msys-paths (then one warning per entry).
    for (const p of chosenPlan) {
      const msys = msysGuard(p.text, { verb: 'allow-set', reference: here, acknowledged: args.allowMsysPaths === true });
      if (msys.kind === 'refuse') {
        return ctx.out.fail(`entry ${p.index}: ${msys.cause}`, msys.fix, EXIT.usage);
      }
      if (msys.kind === 'warn') {
        io.stderr(`entry ${p.index}: ${msys.text}`);
      }
    }
    for (const p of chosenPlan) {
      const life = setEntryLifetime(p, flags);
      if (!life.ok) {
        return bad(life.message.replace(/\.?$/, '.'), `machine admin allow-set ${here} ${action.kind === 'entries' ? `--entries ${action.text}` : '--all-entries'} --for 1h`);
      }
      if (life.source === 'hint') {
        fromHint += 1;
      }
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
    const screen = setReviewScreen({ view, plan, edit, chosenPlan, picked: picked.indices, left, aliases, fromHint, now: now() });
    say(screen.set);
    say(screen.changes);
    ctx.out.detail(`policy of "${target.name}" (${target.uuid}): version ${body.baseVersion} -> ${body.version}, ${body.defaults.length} default entr${body.defaults.length === 1 ? 'y' : 'ies'}; may be applied until ${clockText(body.notAfter, now())} (${relativeText(body.notAfter, now())})`);
    // The cases a type cannot make safe, read on the expansion, BEFORE the question and the passphrase (as `machine admin allow` does).
    for (const e of entries) for (const warning of unsafeTypedWarnings(e, aliases)) say(warning);
    const size = checkPolicySize(body, target.name);
    ctx.out.detail(size.line);
    if (size.over) {
      throw new Error(`${size.error as string}. Pick fewer entries (--entries). Nothing was signed`);
    }
    if (size.warning !== undefined) {
      say(`${size.warning}\n`);
    }
    if (size.olderBuildsNote !== undefined) {
      say(`${size.olderBuildsNote}\n`);
    }
    // An older build refuses the whole document and keeps its previous list: said once, with the one fix.
    const needs = body.v === 5 ? 'command aliases' : body.v === 3 ? 'an input declaration' : body.v === 2 ? 'typed entries or a renewed entry' : undefined;
    if (needs !== undefined) {
      say(`[info] ${needs} need a recent build on "${target.name}": if it refuses this policy, run \`machine cli update\` there\n`);
    }
    for (const n of prepared?.notes ?? []) say(`${n}\n`);
    if (prepared?.fromNothing !== undefined) {
      say(`${prepared.fromNothing}\n`);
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
    let confirmed: boolean;
    try {
      confirmed = await confirmYes(ask, `Allow this on "${target.name}": sign policy version ${body.version} and ${toSelf ? 'install it on this machine' : 'send it'}? [y/N] `);
    } catch (e) {
      if (e instanceof PromptTimeoutError || e instanceof ConfirmRefusedError) {
        throw e;
      }
      throw new Error(`no terminal to confirm the policy: run \`machine admin allow-set ${reference} ${setId} ...\` in a terminal window. Nothing was signed`);
    }
    if (!confirmed) {
      throw new Error('not confirmed: the policy was not confirmed. Nothing was signed or sent');
    }
    if (pair === undefined) {
      pair = await unlockAdminKeyRetry(configDir, prompt, asLines(say));
    }
    say('Signing...\n');
    const signed = signPolicy(body, pair.privateKeyPkcs8);

    // ----- Delivery, as `machine admin allow` does it.
    const sent = await sendSignedPolicy({
      configDir,
      signed,
      previous: current,
      audit: policyAuditVia({ configDir }),
      target,
      toSelf,
      access,
      adminPrivateKeyPkcs8: pair.privateKeyPkcs8,
      now,
      detail: ctx.out.detail,
      outFile: args.out,
      recordFile: policyPendingFile(configDir, target.uuid),
      install: () => installPolicy(configDir, signed, { now: now() }),
    });
    say(sent.out);
    if (sent.err !== '') {
      io.stderr(sent.err);
    }
    const { delivery, failed } = sent;
    const auditWarning = sent.auditWarning === undefined ? {} : { auditWarning: sent.auditWarning };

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
        emit({ kind: 'signed', uuid: target.uuid, name: target.name, version: body.version, delivery, failed, set: view.id, marked: false, declined, error: sent.message, ...auditWarning }, '');
        return EXIT.failure;
      }
    }
    emit({ kind: 'signed', uuid: target.uuid, name: target.name, version: body.version, delivery, failed, set: view.id, picked: picked.indices, marked, ...auditWarning, ...(marked ? { declined: left.map((p) => p.index) } : {}) }, '');
    return failed ? EXIT.failure : EXIT.ok;
  } catch (e) {
    if (e instanceof UnresolvedReferenceError) {
      return fail(e.message, EXIT.reference);
    }
    throw e;
  }
}
