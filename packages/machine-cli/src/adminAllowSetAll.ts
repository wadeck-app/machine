import {
  adminTargetModeVerdict,
  aliasProgramProblem,
  type AliasRewriteResult,
  assertPolicyBody,
  checkPolicySize,
  DEFAULT_APPLY_WINDOW_SECONDS,
  SHELLS,
  type Shell,
  formatManifestError,
  getErrorMessage,
  isRecord,
  type LifetimeInput,
  type Manifest,
  nextPolicyBodyMany,
  parseManifest,
  pickSetEntries,
  planSetAliases,
  planSetEntries,
  type PolicyBody,
  type PolicyEditMany,
  type PolicyEntry,
  proposalConflicts,
  rewriteAliases,
  setEntryLifetime,
  type SetEntryPlan,
  signPolicy,
} from '@wadeck-app/machine-core';
import { msysGuard } from './msysGuard.js';
import { readPendingPolicy, readPolicyRecord } from './policyRecord.js';
import { listOps } from './opOutbox.js';
import { clockText } from './humanTime.js';
import { policyDiffLines } from './policyDiffLines.js';
import { adminEditBase, chooseTargetShell, policyPendingFile, ShellChoiceError, type AdminEditBase } from './adminAllow.js';
import { readManifest } from './batchAllow.js';
import { readVerifiedBase, type SessionRunner } from './editBase.js';
import { entryLine, expansionLines, platformOfShell, renewalLines } from './allowText.js';
import { buildSetEntries } from './allowSetBuild.js';
import { unsafeTypedWarnings } from './allowSafety.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { aliasChangeLines, aliasChecks, useHead } from './cmdAliasText.js';
import type { Prompt } from './admin.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { sessionRunnerFor } from './editAccess.js';
import { adminRelayAccess, type distributePolicy } from './distribute.js';
import { planMessageRightsAdd, signAndSendMessageRights, type MessageRightsAddPlan, type MessageRightsOptions } from './adminMessageRights.js';
import { exportMachineInfo, installPolicy, loadNetwork } from './network.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { confirmYes, ConfirmRefusedError } from './confirmYes.js';
import { readPeerMode } from './peerModes.js';
import { policyAuditVia, type PolicyAuditWriter } from './policyAuditCli.js';
import { sendSignedPolicy } from './policySend.js';
import { PromptTimeoutError } from './prompt.js';
import { arityProblem, problem, unknownShellProblem, usageFail } from './usageFail.js';

// `machine admin allow-set-all --manifest <file|-> [--machines a,b] [--for <duration>] [--check]` (MACH-282, option B of 2026-12-25_network-allow-design.md): the manifest of a
// tool is allowed on several machines with ONE unlock of the admin key, ONE review that names every machine and what changes on it, and then one policy per machine, each signed on
// its own base and sent as `machine admin allow-set` sends it (the same entries in the `defaults` list and the same alias table, each with its own compare-and-set). Nothing is
// widened without the admin signature (hard rule 4); a machine in mode local, or that cannot be read, is listed and skipped with the fix, never signed on a guess.
//
// `machine admin allow <machine>... --manifest <file|->` (decision 208) is the same engine with `allow` set: it also builds on the pending signed policy of a machine,
// asks no passphrase when the copies held here already hold every entry, and ends a partial failure with ONE retry command.

const DETAIL = 'usage: machine admin allow-set-all [--manifest <file|->] [--machines <a,b,...>] [--alias-defs <file|->] [--replace-alias <name>]... [--drop-alias <name>]... [--message-right <topic>:<origin>:<receiver>]... [--times <n> | --for <duration> | --until <date>] [--check]';
const RERUN = (name: string): string => `machine admin allow-set-all --manifest <file|-> --machines ${name}`;

export interface AllowSetAllOptions {
  /** The manifest JSON (batch-allow manifest v1), already read. One per OS family: the alias table is one for every machine. Absent: only `messageRights` is signed. */
  manifest?: string | undefined;
  /** `--message-right <topic>:<origin>:<receiver>` (repeatable): rights ADDED to the network-wide message-rights document, signed with the same passphrase as the policies. */
  messageRights?: string[] | undefined;
  /** References to name (default: this machine and every trusted machine). */
  machines?: string[] | undefined;
  /** `--alias-defs` JSON: the alias definitions of EACH machine (they replace the `aliases` of the manifest, so the commands are the same everywhere and each path is local). */
  aliasDefs?: string | undefined;
  /** `--replace-alias <name>` (repeatable): the definition of that alias in the manifest or `--alias-defs` REPLACES the signed text on every machine that has it (without it a changed text is refused). */
  replaceAlias?: string[] | undefined;
  /** `--drop-alias <name>` (repeatable): that alias AND every entry that uses it are removed on every machine that has it. */
  dropAlias?: string[] | undefined;
  lifetime: LifetimeInput;
  /** Set by `machine admin allow --manifest` (the file as typed, repeated in the retry command). */
  allow?: { manifestFile: string };
  /** `--shell` of `machine admin allow --manifest`: for a machine whose platform is not known here. */
  shell?: Shell | undefined;
  /** Validate and show the plan from the copies held here: no unlock, no connection, nothing signed. */
  check: boolean;
  allowMsysPaths?: boolean;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  warn: (text: string) => void;
  detail?: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  /** Connects to one machine (wake included); the real one is `sessionRunnerFor`. */
  sessionFor: (reference: string) => SessionRunner;
  audit?: PolicyAuditWriter;
  /** Tests only: replaces the delivery of a signed policy. */
  distribute?: typeof distributePolicy;
  /** Tests only: replaces the delivery of the signed message rights. */
  distributeRights?: MessageRightsOptions['distribute'];
}

export type AllowSetAllState = 'planned' | 'installed' | 'queued' | 'unchanged' | 'skipped' | 'failed';

export interface AllowSetAllMachine {
  name: string;
  uuid: string;
  state: AllowSetAllState;
  /** The version signed (or planned). */
  version?: number;
  cause?: string;
  /** Skipped because the machine manages its own list (policy mode local): expected on a normal network, not a failure. */
  byDesign?: true;
  fix?: string;
}

export interface AllowSetAllRights {
  /** planned: --check; signed: stored here and sent; unchanged: every right was already signed; failed: see `signed` (stored or not) and `cause`. */
  state: 'planned' | 'signed' | 'unchanged' | 'failed';
  /** True when the document is signed and stored here (a machine may still have to be told). */
  signed: boolean;
  serial?: number;
  rows: MessageRightsAddPlan['rows'];
  cause?: string;
  fix?: string;
}

export interface AllowSetAllResult {
  kind: 'allow-set-all';
  checked: boolean;
  machines: AllowSetAllMachine[];
  messageRights?: AllowSetAllRights;
}

type Verdict =
  | { kind: 'skip'; cause: string; fix: string; byDesign?: true }
  | { kind: 'unchanged' }
  | { kind: 'change'; current: PolicyBody | undefined; edit: Extract<PolicyEditMany, { changed: true }>; aliases: PolicyBody['aliases']; entries: PolicyEntry[]; already: string[]; refused: SetEntryPlan[]; rewrite: AliasRewriteResult; warnings: string[]; unreplaced: string[]; carried?: { version: number; issuedAt: number; lines: string[] } };

/** The `machine admin allow --manifest` command for `names`, with the flags that change what is signed. */
function allowCommand(o: AllowSetAllOptions, names: string): string {
  const file = o.allow?.manifestFile as string;
  const flags = [['--shell', o.shell], ['--times', o.lifetime.times], ['--for', o.lifetime.for], ['--until', o.lifetime.until]].filter(([, v]) => v !== undefined).map(([flag, v]) => ` ${flag} ${v}`).join('');
  return `machine admin allow ${names} --manifest ${/\s/.test(file) ? `"${file}"` : file}${flags}${o.allowMsysPaths === true ? ' --allow-msys-paths' : ''}`;
}

/** The command that does `name` again. */
const rerunOf = (o: AllowSetAllOptions) => (name: string): string => (o.allow === undefined ? RERUN(name) : allowCommand(o, name));

interface Row {
  ref: string;
  base: AdminEditBase;
  manifest?: Manifest;
  lifetimes?: Array<{ input: LifetimeInput; source: 'hint' | 'chosen' }>;
  verdict?: Verdict;
  /** What `--replace-alias` and `--drop-alias` did on this machine (set when the machine was planned). */
  rewrite?: AliasRewriteResult;
}

/** `byDesign`: the machine decides its own list (policy mode local): not a failure, the exit code ignores it. */
const skip = (cause: string, fix: string, byDesign = false): Verdict => ({ kind: 'skip', cause, fix, ...(byDesign ? { byDesign: true as const } : {}) });
const localFix = (name: string): string => `run \`machine batch-allow ${name} --manifest <file|->\` to send the manifest to it as a set, then decide it ON ${name}: \`machine requests\` there lists it, \`machine policy allow-set <set-id> --all-entries\` signs it (or \`machine policy delegate\` there gives the list back to the admin first)`;

/** What the policy of `row` becomes: the entries of the manifest that are new, renewed or different, in the DEFAULT list, with the aliases they use (the same plan as `admin allow-set --all-entries`). */
function planOf(row: Row, current: PolicyBody | undefined, now: number, o: AllowSetAllOptions): Verdict {
  const { base, manifest, lifetimes } = row as Required<Row>;
  const rerun = rerunOf(o);
  const ctx = { target: base.target.uuid, adminKeyId: base.pin.adminKeyId, now, machineName: base.target.name };
  const name = base.target.name;
  const using = new Set(manifest.entries.flatMap((e) => e.aliases ?? []));
  const contradicted = (o.dropAlias ?? []).filter((n) => using.has(n));
  if (contradicted.length > 0) {
    return skip(`the entries of the manifest use ${contradicted.map((n) => `<@${n}>`).join(', ')} and --drop-alias removes it (with every entry that uses it): the manifest and the flag contradict each other`, `send a manifest without those entries, or do not drop the alias, then \`${rerun(name)}\``);
  }
  // The signed aliases are changed FIRST (the same editor as `cmd-alias set | rm`): the entries are then planned against the table the machine will have, at the version the policy starts from.
  const rewrite = rewriteAliases(current, ctx, { replace: (manifest.aliases ?? []).filter((d) => o.replaceAlias?.includes(d.name) === true), drop: o.dropAlias ?? [] });
  row.rewrite = rewrite;
  const start = rewrite.body;
  const rewritten = rewrite.replaced.length > 0 || rewrite.dropped.length > 0;
  const checks = rewrite.replaced.map((r) => aliasChecks(r));
  const refusals = checks.flatMap((c) => c.refusals);
  if (refusals.length > 0) {
    throw new Error(refusals.join('\n'));
  }
  // A text that differs from the signed one and that --replace-alias does not name stays refused (planSetEntries): the way out is the flag.
  const unreplaced = proposalConflicts(manifest.aliases, start?.aliases).map((c) => c.name);
  const flagHint = unreplaced.length === 0 ? '' : `. <@${unreplaced.join('>, <@')}> is signed here with another text than the manifest gives: add ${unreplaced.map((n) => `--replace-alias ${n}`).join(' ')} to replace it (the review then shows every entry that uses it, before and after)`;
  const plan = manifest.entries.flatMap((e) => planSetEntries([e], [], start, now, platformOfShell(e.shell), manifest.aliases));
  const picked = pickSetEntries({ kind: 'all' }, plan);
  // A definition an entry uses and the machine lacks is signed even when the entry, once expanded, is already allowed: the entry is stored in alias form, the machine must hold the alias.
  const wanted = planSetAliases(manifest.entries, manifest.aliases, start).filter((r) => r.status === 'new' && r.usedBy.length > 0).map((r) => r.name);
  if (!picked.ok && wanted.length === 0 && !rewritten) {
    return plan.every((p) => p.status === 'already-allowed') ? { kind: 'unchanged' } : skip(picked.message, `the refusals above say what to change (or ask the tool for a manifest without them)${flagHint}, then \`${rerun(name)}\``);
  }
  const indices = picked.ok ? picked.indices : [];
  const { defined, aliases, entries } = buildSetEntries({ plan, indices, proposals: manifest.aliases, explicit: wanted, held: start?.aliases, lifetimes: indices.map((i) => (lifetimes[i - 1] as { input: LifetimeInput }).input), stdinOf: (p) => manifest.entries[p.index - 1]?.stdin, now });
  const many = entries.length === 0 && defined.length === 0 ? undefined : nextPolicyBodyMany(start, ctx, entries, defined);
  // Only aliases changed: the policy itself, one version up (nextPolicyBodyMany has nothing to add).
  const edit: PolicyEditMany | undefined = many?.changed === true ? many : rewritten && start !== undefined ? { changed: true, body: { ...start, version: start.version + 1, baseVersion: start.version }, added: [], renewed: [], skipped: [], addedAliases: [], peersWithOwnList: Object.keys(start.peers), prunedExpired: 0, prunedEntries: [] } : undefined;
  if (edit?.changed !== true) {
    return { kind: 'unchanged' };
  }
  const size = checkPolicySize(edit.body, name);
  if (size.over) {
    return skip(size.error as string, `allow fewer entries per manifest, then \`${rerun(name)}\``);
  }
  const already = plan.filter((p) => p.status === 'already-allowed').map((p) => p.id);
  return { kind: 'change', current, edit, aliases, entries, already, refused: plan.filter((p) => !p.pickable && p.status !== 'already-allowed'), rewrite, warnings: checks.flatMap((c) => c.warnings), unreplaced };
}

/**
 * The plan of a machine that has a signed policy never confirmed: its content is kept, on top of the version the machine really holds, so that one document is enough
 * (whichever of the two arrives first, the other is refused, and running the command again converges). Signed again even when the manifest adds nothing to it.
 */
function planOnPending(row: Row, installed: PolicyBody | undefined, pending: PolicyBody, now: number, o: AllowSetAllOptions & { configDir: string }): Verdict {
  const { target, pin, nameOf } = row.base;
  if ('resets' in pending) {
    return skip(`the pending v${pending.version} of ${target.name} repairs its policy store and cannot be built on`, `send it first with \`machine admin resend --policy ${policyPendingFile(o.configDir, target.uuid)}\`, then \`${rerunOf(o)(target.name)}\``);
  }
  const version = installed?.version ?? 0;
  const start: PolicyBody = { ...pending, version, baseVersion: Math.max(version - 1, 0) };
  const planned = planOf(row, start, now, o);
  if (planned.kind === 'skip') {
    return planned;
  }
  const body: PolicyBody = { ...(planned.kind === 'change' ? planned.edit.body : start), version: version + 1, baseVersion: version, adminKeyId: pin.adminKeyId, issuedAt: now, notBefore: now, notAfter: now + DEFAULT_APPLY_WINDOW_SECONDS };
  assertPolicyBody(body);
  const size = checkPolicySize(body, target.name);
  if (size.over) {
    return skip(size.error as string, `allow fewer entries per manifest, then \`${rerunOf(o)(target.name)}\``);
  }
  const change: Extract<Verdict, { kind: 'change' }> = planned.kind === 'change'
    ? planned
    : { kind: 'change', current: installed, edit: { changed: true, body, added: [], renewed: [], skipped: [], addedAliases: [], peersWithOwnList: Object.keys(body.peers), prunedExpired: 0, prunedEntries: [] }, aliases: body.aliases, entries: [], already: row.manifest?.entries.map((e) => e.id) ?? [], refused: [], rewrite: row.rewrite as AliasRewriteResult, warnings: [], unreplaced: [] };
  return { ...change, current: installed, edit: { ...change.edit, body }, carried: { version: pending.version, issuedAt: pending.issuedAt, lines: policyDiffLines(installed, start, nameOf, now) } };
}

/**
 * True when the copy held here is enough to say that `row` needs nothing: reading a machine needs the admin passphrase, which a command with nothing to sign does not ask.
 * Not enough (the machine is read) without a copy, with a pending policy, or after an increment (`listOps`) signed since that copy.
 */
function coveredByCopy(configDir: string, row: Row, now: number, o: AllowSetAllOptions): boolean {
  const { base } = row;
  if (base.toSelf) {
    return base.network.policyMode !== 'local' && planOf(row, base.current, now, o).kind === 'unchanged';
  }
  const held = readPolicyRecord(configDir, base.target.uuid, base.pin.adminPublicKey)?.body;
  return held !== undefined
    && readPendingPolicy(configDir, base.target.uuid, base.pin.adminPublicKey) === undefined
    && !listOps(configDir, base.target.uuid).some((op) => op.body.issuedAt >= held.issuedAt)
    && planOf(row, held, now, o).kind === 'unchanged';
}

/** `--alias-defs`: `{ "<machine>": [{ name, text }] }`; a name that is not a trusted machine (or this one) is refused (a typo would silently leave a machine without its definition). */
function parseAliasDefs(text: string, names: string[]): Record<string, unknown> {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`--alias-defs is not valid JSON (${(e as Error).message}): write { "<machine>": [ { "name": "flow", "text": "/opt/bin/flow" } ] }. Nothing was signed`);
  }
  if (!isRecord(doc)) {
    throw new Error('--alias-defs must be a JSON object { "<machine>": [ { "name": ..., "text": ... } ] }. Nothing was signed');
  }
  const unknown = Object.keys(doc).filter((k) => !names.includes(k));
  if (unknown.length > 0) {
    throw new Error(`--alias-defs names ${unknown.map((k) => JSON.stringify(k)).join(', ')}, not a trusted machine (${names.join(', ')}): write the names that \`machine list\` prints. Nothing was signed`);
  }
  return doc;
}

/** The manifest with the definitions of ONE machine as its `aliases` (replacing the ones it carried): the manifest validator then checks them, as for any manifest. */
function withAliases(manifest: string, mine: unknown): string {
  let doc: unknown;
  try {
    doc = JSON.parse(manifest);
  } catch {
    // Not JSON: parseManifest names the problem.
    return manifest;
  }
  if (!isRecord(doc)) {
    return manifest;
  }
  const { aliases: _replaced, ...rest } = doc;
  return JSON.stringify(mine === undefined ? rest : { ...rest, aliases: mine });
}

/** Phase 1, offline: the machine, its shell and the manifest read with it. A bad manifest or lifetime fails the whole command (the same for every machine), before any passphrase. */
function prepareRow(configDir: string, ref: string, base: AdminEditBase, defs: Record<string, unknown> | undefined, o: AllowSetAllOptions & { manifest: string }): Row {
  const row: Row = { ref, base };
  let shell;
  try {
    shell = chooseTargetShell(configDir, { verb: 'allow', reference: ref, shell: o.shell, say: o.detail ?? (() => undefined), warn: o.warn }, base.target, base.toSelf);
  } catch (e) {
    if (!(e instanceof ShellChoiceError)) {
      throw e;
    }
    return { ...row, verdict: skip(e.cause, e.fix) };
  }
  const name = base.target.name;
  const parsed = parseManifest(defs === undefined ? o.manifest : withAliases(o.manifest, defs[name]), shell);
  if (!parsed.ok) {
    throw new Error(`manifest not valid (read for the shell "${shell}" of ${name}${defs === undefined ? '' : ` with its --alias-defs`}): ${parsed.errors.length} ${parsed.errors.length === 1 ? 'problem' : 'problems'}\n${parsed.errors.map((x) => `  - ${formatManifestError(x)}`).join('\n')}\nNothing was signed`);
  }
  if (defs !== undefined) {
    // The definitions of THIS machine are all there is: the program of each can match (the rule of `cmd-alias set`), and every alias the entries use has one, here or already on the machine.
    for (const d of parsed.manifest.aliases ?? []) {
      const why = aliasProgramProblem(d.text);
      if (why !== undefined) {
        throw new Error(`--alias-defs ${name}: <@${d.name}>: ${why}. Nothing was signed`);
      }
    }
    const known = heldPolicy(configDir, base)?.aliases ?? [];
    const missing = [...new Set(parsed.manifest.entries.flatMap((e) => e.aliases ?? []))].filter((n) => ![...(parsed.manifest.aliases ?? []), ...known].some((d) => d.name === n));
    if (missing.length > 0) {
      return { ...row, verdict: skip(`the entries use ${missing.map((n) => `<@${n}>`).join(', ')} and --alias-defs gives ${name} no definition (the last policy held here has none either)`, `add "${name}": [${missing.map((n) => `{"name":"${n}","text":"<path on ${name}>"}`).join(',')}] to --alias-defs (or \`machine admin cmd-alias set ${name} ${missing[0]} "<text>"\`), then \`${RERUN(name)}\``) };
    }
  }
  const lifetimes = parsed.manifest.entries.map((entry) => {
    const life = setEntryLifetime(entry, o.lifetime);
    if (!life.ok) {
      throw new Error(life.message);
    }
    return life;
  });
  return { ...row, manifest: parsed.manifest, lifetimes };
}

/** Git Bash rewrote a "/path" of the manifest: refused (or warned once with --allow-msys-paths) ONCE for the whole command, whichever machines are skipped. The entry texts are the same on every machine. */
function guardManifestPaths(rows: Row[], o: Pick<AllowSetAllOptions, 'allowMsysPaths' | 'warn'>): void {
  for (const e of rows.find((r) => r.manifest !== undefined)?.manifest?.entries ?? []) {
    const guard = msysGuard(e.text, { verb: 'allow-set', reference: '--manifest', acknowledged: o.allowMsysPaths === true });
    if (guard.kind === 'refuse') {
      throw new Error(`entry ${e.index} (${e.id}): ${guard.cause}. Fix: ${guard.fix}`);
    }
    if (guard.kind === 'warn') {
      o.warn(`entry ${e.index} (${e.id}): ${guard.text}`);
    }
  }
}

/** The policy of a machine as this machine holds it (the installed one for itself, the last verified record for another): what is known BEFORE any read. */
const heldPolicy = (configDir: string, base: AdminEditBase): PolicyBody | undefined => (base.toSelf ? base.current : readPolicyRecord(configDir, base.target.uuid, base.pin.adminPublicKey)?.body);

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One block per machine: what is added, renewed and defined, or why nothing is. Every entry is named (the one confirmation covers N documents). */
function reviewLines(row: Row, now: number): string[] {
  const name = row.base.target.name;
  const v = row.verdict as Verdict;
  if (v.kind === 'skip') {
    return [`${name}  SKIPPED: ${v.cause}. Fix: ${v.fix}`];
  }
  if (v.kind === 'unchanged') {
    return [`${name}  nothing to sign: every entry is already allowed`];
  }
  const { body, added, renewed, addedAliases, peersWithOwnList } = v.edit;
  const actors = [...new Set(added.flatMap((e) => (e.actor === undefined ? [] : [e.actor])))];
  const carried = v.carried === undefined
    ? []
    : [`  [warn] also holds what was signed earlier as v${v.carried.version} and never confirmed by ${name} (signed ${clockText(v.carried.issuedAt, now)}); this signature replaces it:`, ...(v.carried.lines.length === 0 ? ['    (no difference with what the machine holds)'] : v.carried.lines.map((l) => `    ${l}`)), '  added by this command:'];
  const { replaced, dropped } = v.rewrite;
  const droppedEntries = dropped.reduce((n, d) => n + d.uses.length, 0);
  const size = checkPolicySize(body, name);
  const nameOf = row.base.nameOf;
  return [
    `${name}  sign policy version ${body.baseVersion} -> ${body.version}${v.current === undefined ? ' (built from nothing)' : ''}: ${[count(added.length, 'entry added', 'entries added'), ...(renewed.length > 0 ? [`${renewed.length} renewed`] : []), ...(addedAliases.length > 0 ? [count(addedAliases.length, 'alias', 'aliases')] : []), ...(replaced.length > 0 ? [count(replaced.length, 'alias replaced', 'aliases replaced')] : []), ...(dropped.length > 0 ? [count(dropped.length, 'alias dropped', 'aliases dropped'), count(droppedEntries, 'entry dropped', 'entries dropped')] : [])].join(', ')}`,
    // The same review as `machine admin cmd-alias set`: old and new text in full and EVERY entry that uses the alias, before and after.
    ...replaced.flatMap((r) => aliasChangeLines(r, name, nameOf).map((l) => `  ${l}`)),
    ...v.warnings.map((w) => `  [warn] ${w.trimEnd()}`),
    ...carried,
    ...dropped.flatMap((d) => [`  - alias <@${d.name}> = ${d.text}`, ...d.uses.flatMap((u) => [`    - entry ${useHead(u, nameOf)}`, `        was: ${u.before}`]), ...d.emptiedPeerLists.map((p) => `  [warn] ${nameOf(p)} has no entry left in its own list: the default list does not apply to it, so it may run nothing`)]),
    ...added.flatMap((e) => [`  + ${entryLine(e, now)}`, ...expansionLines(e, v.aliases, '      ')]),
    ...renewalLines(renewed, now),
    ...addedAliases.map((a) => `  + alias <@${a.name}> = ${a.text}`),
    ...(v.already.length > 0 ? [`  [info] already allowed, not repeated: ${v.already.join(', ')}`] : []),
    ...actors.map((actor) => `  [info] the program of the actor "${actor}" is a local setting of ${name}: its messages wait until \`machine actor set ${actor} -- <program> [args]\` was run there`),
    ...(v.unreplaced.length > 0 ? [`  [info] ${v.unreplaced.map((n) => `<@${n}>`).join(', ')} is signed here with another text than the manifest gives and is NOT changed: add ${v.unreplaced.map((n) => `--replace-alias ${n}`).join(' ')} to replace it`] : []),
    ...v.refused.map((p) => `  [warn] entry ${p.index} (${p.id}) is not signed: ${p.note ?? p.status}`),
    ...v.entries.flatMap((e) => unsafeTypedWarnings(e, v.aliases).map((w) => w.trimEnd())),
    ...[size.warning, size.olderBuildsNote].filter((t): t is string => t !== undefined).map((t) => `  [info] ${t}`),
    ...(peersWithOwnList.length > 0 ? [`  [warn] these peers have their own list on ${name} and are NOT affected by this change: ${peersWithOwnList.map(row.base.nameOf).join(', ')}. Allow the entries in their own list with \`machine policy allow --peer\` on ${name}`] : []),
  ];
}

export async function allowSetAll(configDir: string, o: AllowSetAllOptions): Promise<AllowSetAllResult> {
  const now = o.now();
  const rightsOnly = o.manifest === undefined;
  if (rightsOnly) {
    if ((o.messageRights ?? []).length === 0) {
      throw new Error('allow-set-all needs --manifest <file|-> or --message-right <topic>:<origin>:<receiver>. Nothing was signed');
    }
    // Flags that act on the policies of a manifest would silently do nothing: refuse them.
    const stray = [['--alias-defs', o.aliasDefs !== undefined], ['--replace-alias', (o.replaceAlias ?? []).length > 0], ['--drop-alias', (o.dropAlias ?? []).length > 0], ['--machines', o.machines !== undefined], ['--times/--for/--until', Object.keys(o.lifetime).length > 0]].filter(([, used]) => used).map(([flag]) => flag as string);
    if (stray.length > 0) {
      throw new Error(`${stray.join(', ')} acts on the policies of a manifest and no --manifest is given (only --message-right is signed). Fix: add --manifest <file|->, or remove ${stray.length === 1 ? 'that flag' : 'those flags'}. Nothing was signed`);
    }
  }
  const both = (o.dropAlias ?? []).filter((n) => o.replaceAlias?.includes(n) === true);
  if (both.length > 0) {
    throw new Error(`<@${both.join('>, <@')}> is named by both --replace-alias and --drop-alias: choose one. Nothing was signed`);
  }
  // The current signed rights are read and verified HERE, before any passphrase: a document that does not verify, or a bad reference, stops the command with the fix.
  const rights = (o.messageRights ?? []).length === 0 ? undefined : planMessageRightsAdd(configDir, o.messageRights as string[], now);
  const trusted = [exportMachineInfo(configDir).name, ...loadNetwork(configDir, now).directory.machines().map((m) => m.name)];
  const refs = rightsOnly ? [] : [...new Set(o.machines ?? trusted)];
  const manifestText = o.manifest ?? '';
  const bases = refs.map((ref) => adminEditBase(configDir, ref, now, { deferRemote: !o.check }));
  const defs = o.aliasDefs === undefined ? undefined : parseAliasDefs(o.aliasDefs, trusted);
  const rows = refs.map((ref, i) => prepareRow(configDir, ref, bases[i] as AdminEditBase, defs, { ...o, manifest: manifestText }));
  guardManifestPaths(rows, o);
  // A --drop-alias that no copy held here knows is a typo: refused before the passphrase and the reads (the copy can be old: `machine admin policy refresh <machine>` updates it; the machines read below are checked again).
  const held = new Set(bases.flatMap((b) => heldPolicy(configDir, b)?.aliases ?? []).map((d) => d.name));
  const unknownDrops = (o.dropAlias ?? []).filter((n) => !held.has(n));
  if (unknownDrops.length > 0 && rows.some((r) => r.manifest !== undefined)) {
    throw new Error(`--drop-alias ${unknownDrops.join(', ')}: no policy held here (${refs.join(', ')}) defines ${unknownDrops.length === 1 ? 'it' : 'them'}. Fix: check the name with \`machine admin cmd-alias list <machine>\`, or \`machine admin policy refresh <machine>\` if the copy is old. Nothing was signed`);
  }
  // A typo must not leave the flag doing nothing: a replaced alias needs a definition (manifest or --alias-defs) on at least one machine, before any passphrase.
  const defined = new Set(rows.flatMap((r) => (r.manifest?.aliases ?? []).map((d) => d.name)));
  const lost = (o.replaceAlias ?? []).filter((n) => !defined.has(n));
  if (lost.length > 0 && rows.some((r) => r.manifest !== undefined)) {
    throw new Error(`--replace-alias ${lost.join(', ')}: no machine has a definition for ${lost.length === 1 ? 'it' : 'them'} in the manifest "aliases" or in --alias-defs, so there is no new text to sign. Give the definition, or remove the flag. Nothing was signed`);
  }
  const needsRead = !o.check && rows.some((r) => r.verdict === undefined && !r.base.toSelf);

  if (o.allow !== undefined && rows.every((r) => r.verdict === undefined && coveredByCopy(configDir, r, now, o))) {
    o.say(`[ok] nothing to sign: every entry of the manifest is already allowed on ${rows.map((r) => r.base.target.name).join(', ')}. The machines were not read (no passphrase asked): this is what the copies held here say; \`machine admin policy refresh <machine>\` reads one.\n`);
    return { kind: 'allow-set-all', checked: false, machines: rows.map((r) => ({ name: r.base.target.name, uuid: r.base.target.uuid, state: 'unchanged' as const })) };
  }

  // Phase 2: ONE unlock (it signs every read and every policy), then the base of every machine and its plan.
  if (needsRead) {
    o.warn(`Reading the policy of ${count(rows.filter((r) => r.verdict === undefined && !r.base.toSelf).length, 'machine', 'machines')} (nothing is run or changed): the admin passphrase also signs the policies below.\n`);
  }
  const pair = !o.check && (rows.some((r) => r.verdict === undefined) || (rights?.added ?? 0) > 0) ? await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.warn)) : undefined;
  for (const row of rows) {
    if (row.verdict !== undefined) {
      continue;
    }
    const { base } = row;
    const name = base.target.name;
    if (base.toSelf ? base.network.policyMode === 'local' : false) {
      row.verdict = skip(`${name} (this machine) manages its own allow list (policy mode local): an admin signature would be refused here`, `use \`machine policy allow-set\` on this machine, or \`machine policy delegate\` to give the list back to the admin first`, true);
      continue;
    }
    let current = base.current;
    if (o.check) {
      // Nothing is read: the copy held here, and what the machine last reported of its mode.
      const verdict = base.toSelf ? undefined : adminTargetModeVerdict({ machine: name, command: 'machine admin allow-set-all', local: localFix(name), now, known: readPeerMode(configDir, base.target.uuid).known });
      if (verdict?.kind === 'refuse') {
        row.verdict = skip(verdict.cause, verdict.fix, true);
        continue;
      }
      for (const n of base.notes) o.say(`${n}\n`);
    } else if (!base.toSelf) {
      // The read can wake a sleeping machine (seconds of silence): say what is going on so that nobody types ahead.
      o.say(`[info] reading ${name}... (a sleeping machine is woken first, this can take a while)\n`);
      const fetched = await readVerifiedBase(configDir, { pin: base.pin, target: base.target }, { withSession: o.sessionFor(row.ref), key: (pair as NonNullable<typeof pair>).privateKeyPkcs8, now: o.now });
      if (!fetched.ok) {
        const held = o.allow === undefined ? undefined : readPendingPolicy(configDir, base.target.uuid, base.pin.adminPublicKey);
        row.verdict = skip(
          `${fetched.reason === 'unreachable' ? `${name} cannot be reached (${fetched.fix})` : fetched.cause}${held === undefined ? '' : `; its pending v${held.body.version} is untouched`}`,
          fetched.reason === 'mode-local' ? localFix(name) : fetched.reason === 'unreachable' ? `start ${name} (\`machine wake ${name}\` wakes it when a wake address is configured), then \`${rerunOf(o)(name)}\`` : fetched.fix,
          fetched.reason === 'mode-local',
        );
        continue;
      }
      current = fetched.base?.body;
      for (const w of fetched.warnings) o.say(`${w}\n`);
    }
    try {
      // Read AFTER the machine: what it already covers is cleared by the read, what is left is newer than what it holds.
      const pending = o.allow === undefined || base.toSelf ? undefined : readPendingPolicy(configDir, base.target.uuid, base.pin.adminPublicKey)?.body;
      row.verdict = pending === undefined ? planOf(row, current, o.now(), o) : planOnPending(row, current, pending, o.now(), { ...o, configDir });
    } catch (e) {
      row.verdict = skip((e as Error).message, `fix the cause, then \`${rerunOf(o)(name)}\``);
    }
  }
  // --drop-alias of a name that no machine holds is a typo, not a no-op: nothing is reviewed or signed.
  const planned = rows.filter((r) => r.rewrite !== undefined);
  const nothing = (o.dropAlias ?? []).filter((n) => planned.length > 0 && !planned.some((r) => r.rewrite?.dropped.some((d) => d.name === n) === true));
  if (nothing.length > 0) {
    throw new Error(`--drop-alias ${nothing.join(', ')}: no machine read here defines ${nothing.length === 1 ? 'it' : 'them'} (${planned.map((r) => r.base.target.name).join(', ')}): check the name with \`machine admin cmd-alias list <machine>\`. Nothing was signed`);
  }

  // Phase 3: the review, one block per machine.
  const changes = rows.filter((r) => r.verdict?.kind === 'change');
  const first = rows.find((r) => r.manifest !== undefined)?.manifest;
  const hints = rows.some((r) => r.lifetimes?.some((l) => l.source === 'hint') === true);
  if (!rightsOnly) {
    o.say(`Allow "${first?.name ?? 'the manifest'}"${first?.tool === undefined ? '' : ` (${first.tool})`} on ${count(rows.length, 'machine', 'machines')}: ${rows.map((r) => r.base.target.name).join(', ')}${hints ? '. Each lifetime is the hint of the tool (--times, --for or --until replace it for every entry)' : ''}\n`);
  }
  for (const row of rows) o.say(`${reviewLines(row, o.now()).join('\n')}\n`);
  if (rights !== undefined) {
    o.say(rightsReview(rights));
  }
  const machine = (row: Row, state: AllowSetAllState, extra: Partial<AllowSetAllMachine> = {}): AllowSetAllMachine => {
    const v = row.verdict;
    return { name: row.base.target.name, uuid: row.base.target.uuid, state, ...(v?.kind === 'change' ? { version: v.edit.body.version } : {}), ...(v?.kind === 'skip' ? { cause: v.cause, fix: v.fix, ...(v.byDesign === true ? { byDesign: true as const } : {}) } : {}), ...extra };
  };
  if (o.check) {
    o.say('[info] --check: nothing was signed and the machines were not read: each block is built on the last verified copy held here (`machine admin policy refresh <machine>` reads one); the real run reads every machine first\n');
    return { kind: 'allow-set-all', checked: true, machines: rows.map((r) => machine(r, r.verdict?.kind === 'skip' ? 'skipped' : r.verdict?.kind === 'unchanged' ? 'unchanged' : 'planned')), ...(rights === undefined ? {} : { messageRights: { state: 'planned' as const, signed: false, serial: rights.body.serial, rows: rights.rows } }) };
  }
  const done = rows.map((r) => (r.verdict?.kind === 'change' ? undefined : machine(r, r.verdict?.kind === 'unchanged' ? 'unchanged' : 'skipped')));
  const rightsToSign = rights !== undefined && rights.added > 0 ? rights : undefined;
  if (rights !== undefined && rightsToSign === undefined) {
    o.say('[ok] message rights: every right is already signed, nothing to sign\n');
  }
  const unchangedRights = rights === undefined || rightsToSign !== undefined ? {} : { messageRights: { state: 'unchanged' as const, signed: false, rows: rights.rows } };
  const sayRetry = (machines: AllowSetAllMachine[]): void => {
    const names = machines.filter((m) => m.state === 'failed' || (m.state === 'skipped' && m.byDesign !== true)).map((m) => m.name);
    if (o.allow !== undefined && names.length > 0) {
      o.warn(`Retry, once ${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} fixed or awake: ${allowCommand(o, names.join(' '))}\n`);
    }
  };
  if (changes.length === 0 && rightsToSign === undefined) {
    sayRetry(done as AllowSetAllMachine[]);
    return { kind: 'allow-set-all', checked: false, machines: done as AllowSetAllMachine[], ...unchangedRights };
  }

  // Phase 4: one question for all, then each policy is signed and sent on its own.
  o.say('[info] Do not press Enter yet: the question comes next.\n');
  let confirmed: boolean;
  try {
    const what = [...(changes.length > 0 ? [`${count(changes.length, 'policy', 'policies')} (one per machine marked "sign" above)`] : []), ...(rightsToSign === undefined ? [] : [`the message rights (${count(rightsToSign.added, 'right', 'rights')} added, listed above)`])].join(' and ');
    confirmed = await confirmYes(o.ask, `Sign ${what} and send ${changes.length + (rightsToSign === undefined ? 0 : 1) === 1 ? 'it' : 'them'}? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError || e instanceof ConfirmRefusedError) {
      throw e;
    }
    throw new Error(`no terminal to confirm the policies: run \`${o.allow === undefined ? 'machine admin allow-set-all ...' : allowCommand(o, refs.join(' '))}\` in a terminal window. Nothing was signed`);
  }
  if (!confirmed) {
    o.say('[info] cancelled: nothing was signed or sent\n');
    throw new Error('not confirmed: you answered n. Nothing was signed or sent');
  }
  o.say('Signing...\n');
  const key = (pair as NonNullable<typeof pair>).privateKeyPkcs8;
  const access = adminRelayAccess(configDir, undefined);
  const results = rows.map((r, i) => done[i]);
  for (const [i, row] of rows.entries()) {
    const v = row.verdict;
    if (v?.kind !== 'change') {
      continue;
    }
    const { target, toSelf } = row.base;
    try {
      const signed = signPolicy(v.edit.body, key);
      const sent = await sendSignedPolicy({
        configDir,
        signed,
        previous: v.current,
        audit: o.audit ?? policyAuditVia({ configDir }),
        target,
        toSelf,
        access: toSelf ? undefined : access,
        adminPrivateKeyPkcs8: key,
        now: o.now,
        detail: o.detail,
        recordFile: policyPendingFile(configDir, target.uuid),
        ...(o.distribute !== undefined ? { distribute: o.distribute } : {}),
        install: () => installPolicy(configDir, signed, { now: o.now() }),
      });
      o.say(sent.out);
      if (sent.err !== '') {
        o.warn(sent.err);
      }
      const state: AllowSetAllState = sent.failed || sent.delivery === 'file' ? 'failed' : sent.delivery === 'inbox' || sent.delivery === 'offline' ? 'queued' : 'installed';
      results[i] = machine(row, state, state === 'failed' ? { cause: sent.err.trim() || 'the policy was written to a file only, nothing was sent', fix: `\`machine admin resend --policy ${policyPendingFile(configDir, target.uuid)}\` sends the signed policy again` } : {});
    } catch (e) {
      results[i] = machine(row, 'failed', { cause: (e as Error).message, fix: `\`${rerunOf(o)(target.name)}\` (nothing else was changed on ${target.name})` });
    }
  }
  const machines = results as AllowSetAllMachine[];
  const signedRights = rightsToSign === undefined ? undefined : await signRights(configDir, rightsToSign, key, o);
  for (const m of machines) {
    const line = m.state === 'installed' ? `[ok] ${m.name}: policy version ${m.version} delivered` : m.state === 'queued' ? `[ok] ${m.name}: policy version ${m.version} signed and kept for ${m.name}: it applies when the machine is online` : m.state === 'unchanged' ? `[ok] ${m.name}: already allowed, nothing signed` : `[${m.state === 'failed' ? 'fail' : 'skip'}] ${m.name}: ${m.cause}. Fix: ${m.fix}`;
    (m.state === 'failed' || m.state === 'skipped' ? o.warn : o.say)(`${line}\n`);
  }
  const failedPolicies = machines.filter((m) => m.state === 'failed' || m.state === 'skipped').map((m) => m.name);
  if (signedRights !== undefined && (failedPolicies.length > 0 || signedRights.state === 'failed')) {
    // Both documents share one passphrase: after a partial result say exactly what exists and what does not.
    const signedNames = [...machines.filter((m) => m.state === 'installed' || m.state === 'queued').map((m) => `the policy of ${m.name}`), ...(signedRights.signed ? ['the message rights'] : [])];
    const notSigned = [...failedPolicies.map((n) => `the policy of ${n}`), ...(signedRights.signed ? [] : ['the message rights'])];
    o.warn(`Signed: ${signedNames.join(', ') || 'nothing'}. Not signed or not delivered: ${notSigned.join(', ') || 'nothing (a machine still has to be told, see above)'}.\n`);
  }
  sayRetry(machines);
  return { kind: 'allow-set-all', checked: false, machines, ...(signedRights === undefined ? unchangedRights : { messageRights: signedRights }) };
}

const ALLOW_DETAIL = 'usage: machine admin allow <machine> [<machine>...] --manifest <file|-> [--shell cmd|ps|bash|sh] [--times <n> | --for <duration> | --until <date>] [--allow-msys-paths]';

/** `machine admin allow <machine>... --manifest <file|->`: the CLI front of `allowSetAll` with `allow` set. */
export async function runAllowManifest(ctx: CommandContext, prompt: Prompt, ask: (label: string) => Promise<string>): Promise<number> {
  const { args, rest, io, configDir, fail, emit } = ctx;
  const machines = rest.slice(1);
  const file = args.manifest as string;
  const example = `machine admin allow laptop server --manifest ${file}`;
  if (machines.length === 0) {
    return usageFail(ctx, problem('`machine admin allow --manifest` needs a machine.', example, ALLOW_DETAIL));
  }
  const stray = ([['-- <command>', args.passthrough.length > 0], ['--remove', args.remove], ['--list', args.list], ['--prune-expired', args.pruneExpired === true], ['--max-entries', args.maxEntries !== undefined], ['--index', args.index !== undefined], ['--actor', args.actor !== undefined], ['--renew', args.renew === true], ['--stdin', args.stdin !== undefined], ['--out', args.out !== undefined], ['--check', args.check === true]] as const).filter(([, used]) => used).map(([flag]) => flag);
  if (stray.length > 0) {
    return usageFail(ctx, problem(`--manifest cannot be combined with ${stray.join(', ')}: the manifest gives the entries (command, actor, stdin).`, example, ALLOW_DETAIL));
  }
  if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
    return usageFail(ctx, unknownShellProblem(args.shell, example));
  }
  const read = await readManifest(file, io);
  if (!read.ok) {
    if (read.kind === 'usage') {
      return usageFail(ctx, problem(read.message, read.fix.replace('batch-allow <machine>', 'admin allow <machine>'), read.detail));
    }
    return fail(`manifest not valid: ${(read.errors ?? []).map((e) => formatManifestError(e)).join('; ') || read.message}. Nothing was signed`);
  }
  try {
    const result = await allowSetAll(configDir, {
      manifest: read.text,
      allow: { manifestFile: file },
      machines,
      shell: args.shell as Shell | undefined,
      lifetime: { ...(args.times !== undefined ? { times: args.times } : {}), ...(args.for !== undefined ? { for: args.for } : {}), ...(args.until !== undefined ? { until: args.until } : {}) },
      check: false,
      allowMsysPaths: args.allowMsysPaths === true,
      prompt,
      ask,
      say: args.json ? io.stderr : io.stdout,
      warn: io.stderr,
      detail: ctx.out.detail,
      now: () => Math.floor((io.now?.() ?? new Date()).getTime() / 1000),
      sessionFor: (reference) => sessionRunnerFor(ctx, reference),
    });
    emit(result, '');
    return allowSetAllExit(result);
  } catch (e) {
    if (e instanceof UnresolvedReferenceError) {
      return fail(getErrorMessage(e), EXIT.reference);
    }
    throw e;
  }
}

/** The review block of the rights to add: one row each, new or already signed. */
function rightsReview(plan: MessageRightsAddPlan): string {
  const w = (pick: (r: MessageRightsAddPlan['rows'][number]) => string): number => Math.max(...plan.rows.map((r) => pick(r).length));
  const [t, from, to] = [w((r) => r.topic), w((r) => r.origin), w((r) => r.receiver)];
  const rows = plan.rows.map((r) => `  ${r.topic.padEnd(t)}  ${r.origin.padEnd(from)} -> ${r.receiver.padEnd(to)}  ${r.status === 'new' ? 'new' : 'already present'}`);
  const head = plan.added === 0 ? 'message rights  nothing to sign: every right is already signed' : `message rights  sign serial ${plan.body.serial} (${plan.current === undefined ? 'built from nothing' : `serial ${plan.current.body.serial} kept, ${count(plan.added, 'right', 'rights')} added`}); network-wide`;
  return `${[head, `  ${'topic'.padEnd(t)}  ${'origin'.padEnd(from)}    ${'receiver'}`, ...rows].join('\n')}\n`;
}

/** Signs the message rights with the key already unlocked for the policies; never throws: the state says what exists and the command that finishes. */
async function signRights(configDir: string, plan: MessageRightsAddPlan, key: Parameters<typeof signAndSendMessageRights>[2], o: AllowSetAllOptions): Promise<AllowSetAllRights> {
  const again = (plan.rows.filter((r) => r.status === 'new').map((r) => `--message-right ${r.topic}:${r.origin}:${r.receiver}`)).join(' ');
  try {
    const sent = await signAndSendMessageRights(configDir, plan, key, { now: o.now, ...(o.detail !== undefined ? { detail: o.detail } : {}), ...(o.distributeRights !== undefined ? { distribute: o.distributeRights } : {}) });
    if (sent.failed === undefined) {
      o.say(sent.result.out);
      return { state: 'signed', signed: true, serial: plan.body.serial, rows: plan.rows };
    }
    o.warn(`${sent.failed}\n`);
    return { state: 'failed', signed: true, serial: plan.body.serial, rows: plan.rows, cause: 'the message rights are signed and stored here, but a machine could not be told', fix: 'run the retry command printed above' };
  } catch (e) {
    const cause = (e as Error).message;
    const fix = `\`machine admin allow-set-all ${again}\` (the policies already signed are not signed again)`;
    o.warn(`[fail] message rights NOT signed: ${cause}. Fix: ${fix}\n`);
    return { state: 'failed', signed: false, rows: plan.rows, cause, fix };
  }
}

/** Exit 0 for --check, and when every machine is installed, queued, already allowed or skipped BY DESIGN (policy mode local, named by its [skip] line); 1 on a failed or unreadable machine, a refusal or failed message rights. */
export function allowSetAllExit(result: AllowSetAllResult): number {
  const fine = (m: AllowSetAllMachine): boolean => m.state === 'installed' || m.state === 'queued' || m.state === 'unchanged' || (m.state === 'skipped' && m.byDesign === true);
  return result.checked || (result.messageRights?.state !== 'failed' && result.machines.every(fine)) ? EXIT.ok : EXIT.failure;
}

/** `machine admin allow-set-all`: see `allowSetAllExit`. */
export async function runAllowSetAll(ctx: CommandContext, prompt: Prompt, ask: (label: string) => Promise<string>): Promise<number> {
  const { args, rest, io, configDir, fail, emit } = ctx;
  if (rest.length > 1) {
    return usageFail(ctx, arityProblem('admin allow-set-all', '--manifest <file|->', undefined, rest[1], DETAIL));
  }
  if (args.manifest === undefined && (args.messageRight ?? []).length === 0) {
    return usageFail(ctx, problem('`machine admin allow-set-all` needs --manifest <file|-> and/or --message-right <topic>:<origin>:<receiver>.', 'machine admin allow-set-all --manifest manifest.json --message-right flow-request:yoga6:mac-m2 --check', DETAIL));
  }
  const machines = args.machines?.split(',').map((m) => m.trim());
  if (machines?.some((m) => m === '') === true) {
    return usageFail(ctx, problem('--machines needs machine names separated by commas.', 'machine admin allow-set-all --manifest manifest.json --machines laptop,server', DETAIL));
  }
  const read = args.manifest === undefined ? undefined : await readManifest(args.manifest, io);
  if (read !== undefined && !read.ok) {
    if (read.kind === 'usage') {
      return usageFail(ctx, problem(read.message, read.fix.replace('batch-allow <machine>', 'admin allow-set-all'), read.detail));
    }
    return fail(`manifest not valid: ${(read.errors ?? []).map((e) => formatManifestError(e)).join('; ') || read.message}. Nothing was signed`);
  }
  if (args.aliasDefs === '-' && args.manifest === '-') {
    return usageFail(ctx, problem('--manifest - and --alias-defs - both read the standard input.', 'machine admin allow-set-all --manifest - --alias-defs defs.json', DETAIL));
  }
  const defs = args.aliasDefs === undefined ? undefined : await readManifest(args.aliasDefs, io, '--alias-defs');
  if (defs !== undefined && !defs.ok) {
    return usageFail(ctx, problem(defs.message, 'machine admin allow-set-all --manifest <file|-> --alias-defs defs.json --check', 'defs.json is { "<machine>": [ { "name": "flow", "text": "<path on that machine>" } ] }'));
  }
  const say = args.json ? io.stderr : io.stdout;
  try {
    const result = await allowSetAll(configDir, {
      manifest: read?.text,
      messageRights: args.messageRight,
      machines,
      aliasDefs: defs?.text,
      replaceAlias: args.replaceAlias,
      dropAlias: args.dropAlias,
      lifetime: { ...(args.times !== undefined ? { times: args.times } : {}), ...(args.for !== undefined ? { for: args.for } : {}), ...(args.until !== undefined ? { until: args.until } : {}) },
      check: args.check,
      allowMsysPaths: args.allowMsysPaths === true,
      prompt,
      ask,
      say,
      warn: io.stderr,
      detail: ctx.out.detail,
      now: () => Math.floor((io.now?.() ?? new Date()).getTime() / 1000),
      sessionFor: (reference) => sessionRunnerFor(ctx, reference),
    });
    emit(result, '');
    return allowSetAllExit(result);
  } catch (e) {
    if (e instanceof UnresolvedReferenceError) {
      return fail(getErrorMessage(e), EXIT.reference);
    }
    throw e;
  }
}
