import { msysGuard } from './msysGuard.js';
import {
  DEFAULT_APPLY_WINDOW_SECONDS,
  aliasesToSign,
  checkPolicySize,
  effectiveTable,
  nextPolicyBodyMany,
  parseAliasPick,
  pickSetEntries,
  planSetAliases,
  planSetEntries,
  setEntryLifetime,
  signPolicy,
  type LifetimeInput,
  type PolicyBody,
  type PolicyEntry,
  type SetEntryPlan,
  type SetPickAction,
} from '@wadeck-app/machine-core';
import { withPassphraseRetry } from './admin.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { refuseUnsafePathTokens, unsafeTypedWarnings } from './allowSafety.js';
import { localSets, resolveFailure, resolveLocal } from './allowSetLocalClient.js';
import { setReviewScreen } from './allowSetReview.js';
import { buildAllowEntry, platformOfShell } from './allowText.js';
import { clockText, relativeText } from './humanTime.js';
import { exportMachineInfo, installPolicy, loadNetwork, activePolicyState } from './network.js';
import { readPolicyMode } from './policyMode.js';
import { confirm, unlockLocalKey, type LocalIo } from './policyLocal.js';

// MACH-168: a machine in policy mode `local` decides the sets of commands that callers asked of it (`machine batch-allow`), ON that machine, with its OWN policy key:
//   `machine policy allow-set <set-id> (--entries <numbers> | --all-entries) [--aliases <names>] [--times | --for | --until]`: ONE review screen (every entry in full, the same screen as
//   `machine admin allow-set`), ONE local passphrase, ONE policy signed with the local policy key (the same checks as `machine policy allow`: the entries are built, checked for unsafe
//   path tokens and typed warnings, the size is checked, all BEFORE the question and the passphrase), then the entries not picked are marked declined.
//   `machine policy deny-set <set-id> [--reason <text>]`: restricting only, so no key and no passphrase (as `machine admin allow-set --deny`); the set is resolved by the daemon of
//   this machine (the local op `allowSetLocal`), which needs no notice-recipients list: only the machine that HOLDS the set resolves it here.
// A set grants nothing by itself: only the policy signed here adds a right (hard rule 4, mode local: the local key, for what runs on this machine only).

export interface LocalAllowSetOptions extends LocalIo {
  /** The first characters of the set id, as `machine requests` prints them. */
  setId: string;
  action: SetPickAction;
  /** `--aliases <names>`: proposed aliases to sign alone or with the entries. */
  aliasPicks?: string;
  lifetime?: LifetimeInput;
  /** `--allow-msys-paths`: sign an entry that really names the Git for Windows folder. */
  allowMsysPaths?: boolean;
}

export type LocalAllowSetResult =
  | { kind: 'unchanged'; reason: 'already-allowed' }
  | { kind: 'signed'; version: number; keyId: string; set: string; picked: number[]; marked: boolean; declined: number[] };

const notLocal = (selfName: string): Error =>
  new Error(`the allow list of this machine is managed by the admin: decide the set with \`machine admin allow-set ${selfName} <set-id> ...\` on the admin machine, or take the list over with \`machine policy local enable\` (this machine then manages its own list and ignores admin-signed policies). Nothing was signed`);

export async function runLocalAllowSet(configDir: string, o: LocalAllowSetOptions): Promise<LocalAllowSetResult> {
  const self = exportMachineInfo(configDir);
  const mode = readPolicyMode(configDir);
  if (mode.mode !== 'local') {
    throw notLocal(self.name);
  }
  const network = loadNetwork(configDir, o.now());
  const nameOf = (uuid: string): string => (uuid === self.uuid ? self.name : network.directory.machines().find((m) => m.uuid === uuid)?.name ?? uuid);

  // ----- The set, read from the daemon of this machine (it owns the store and the audit chain).
  const sets = await localSets(configDir);
  const matches = sets.filter((s) => s.id.startsWith(o.setId));
  if (matches.length !== 1) {
    const waiting = sets.length === 0 ? `no set waits on ${self.name}` : `the sets that wait on ${self.name}: ${sets.map((s) => `${s.id.slice(0, 8)} "${s.name}" from ${s.peerName}`).join('; ')}`;
    o.detail?.(`${waiting}. \`machine requests\` lists them; a set that was withdrawn, denied, decided or expired is not listed any more`);
    if (matches.length === 0) {
      throw new UnresolvedReferenceError(`no set whose id starts with "${o.setId}" waits on ${self.name}. Fix: machine requests (it lists the sets that wait, with their ids)`);
    }
    throw new Error(`"${o.setId}" starts ${matches.length} sets on ${self.name}: give more characters. Nothing was signed`);
  }
  const view = matches[0] as (typeof sets)[number];

  // The base of the edit: the installed local policy; when none is readable the counters still give the base (a delegate and a new enable keep going from them).
  const state = activePolicyState(configDir);
  const current: PolicyBody | undefined =
    network.policy ?? (state.version > 0 ? { v: 1, target: self.uuid, version: state.version, baseVersion: state.version - 1, adminKeyId: mode.localKeyId, issuedAt: 0, notBefore: 0, notAfter: 0, defaults: [], peers: {} } : undefined);

  // ----- What each entry is, against the policy of this machine.
  const plan: SetEntryPlan[] = view.entries.flatMap((e) => planSetEntries([e], view.declined, network.policy, o.now(), platformOfShell(e.shell), view.aliases));
  const picked = pickSetEntries(o.action, plan);
  if (!picked.ok) {
    throw new Error(`${picked.message}. Nothing was signed. Fix: machine policy allow-set ${view.id.slice(0, 8)} --entries <numbers or ids>`);
  }
  const aliasRows = planSetAliases(view.entries, view.aliases, network.policy);
  const aliasPick = o.aliasPicks === undefined ? { ok: true as const, names: [] as string[] } : parseAliasPick(o.aliasPicks, aliasRows);
  if (!aliasPick.ok) {
    throw new Error(`${aliasPick.message}. Nothing was signed. Fix: machine policy allow-set ${view.id.slice(0, 8)} --aliases <names>`);
  }
  const chosenPlan = picked.indices.map((i) => plan[i - 1] as SetEntryPlan);
  const flags = o.lifetime ?? {};
  // The alias definitions the picked entries use, signed in the SAME body as the entries (the owner reads what the target will expand).
  const defined = aliasesToSign(plan, picked.indices, view.aliases, aliasPick.names);
  const aliases = effectiveTable(current?.aliases, defined);
  const entries: PolicyEntry[] = [];
  let fromHint = 0;
  // Git Bash rewrote a "/path" before the set was made: refused before anything is built, shown or asked, unless --allow-msys-paths (then one warning per entry).
  for (const p of chosenPlan) {
    const msys = msysGuard(p.text, { verb: 'allow-set', reference: `${self.name} ${view.id.slice(0, 8)}`, acknowledged: o.allowMsysPaths === true });
    if (msys.kind === 'refuse') {
      throw new Error(`entry ${p.index}: ${msys.cause} Fix: ${msys.fix.replace(/machine admin allow-set \S+ (\S+) --deny/, 'machine policy deny-set $1')}`);
    }
    if (msys.kind === 'warn') {
      o.warn(`entry ${p.index}: ${msys.text}`);
    }
  }
  for (const p of chosenPlan) {
    const life = setEntryLifetime(p, flags);
    if (!life.ok) {
      throw new Error(`${life.message.replace(/\.?$/, '.')} Nothing was signed. Fix: machine policy allow-set ${view.id.slice(0, 8)} --entries ${picked.indices.join(',')} --for 1h`);
    }
    if (life.source === 'hint') {
      fromHint += 1;
    }
    const built = buildAllowEntry(p.text, p.shell, life.input, o.now(), view.entries.find((e) => e.index === p.index)?.stdin, aliases);
    refuseUnsafePathTokens(built, aliases);
    entries.push(built);
  }
  const edit = nextPolicyBodyMany(current, { target: self.uuid, adminKeyId: mode.localKeyId, now: o.now(), machineName: self.name, windowSeconds: DEFAULT_APPLY_WINDOW_SECONDS }, entries, defined);
  if (!edit.changed) {
    o.say(`every picked entry is already allowed on "${self.name}": nothing to sign\n`);
    return { kind: 'unchanged', reason: 'already-allowed' };
  }
  const { body } = edit;

  // ----- Show it: everything before the question and the passphrase.
  const left = o.action.kind === 'aliases' ? [] : plan.filter((p) => p.pickable && !picked.indices.includes(p.index));
  const screen = setReviewScreen({ view, plan, edit, chosenPlan, picked: picked.indices, left, aliases, fromHint, now: o.now() });
  o.say(screen.set);
  o.say(screen.changes);
  o.detail?.(`policy of this machine "${self.name}" (${self.uuid}): version ${body.baseVersion} -> ${body.version}, ${body.defaults.length} default entr${body.defaults.length === 1 ? 'y' : 'ies'}; may be applied until ${clockText(body.notAfter, o.now())} (${relativeText(body.notAfter, o.now())})`);
  for (const e of entries) for (const warning of unsafeTypedWarnings(e, aliases)) o.say(warning);
  const size = checkPolicySize(body, self.name);
  o.detail?.(size.line);
  if (size.over) {
    throw new Error(`${size.error as string}. Pick fewer entries (--entries). Nothing was signed`);
  }
  if (size.warning !== undefined) {
    o.say(`${size.warning}\n`);
  }
  const needs = body.v === 5 ? 'command aliases' : body.v === 3 ? 'an input declaration' : body.v === 2 ? 'typed entries or a renewed entry' : undefined;
  if (needs !== undefined) {
    o.say(`[info] ${needs} need a recent build on "${self.name}": if it refuses this policy, run \`machine cli update\`\n`);
  }
  if (edit.peersWithOwnList.includes(view.peer)) {
    o.say(`[warn] ${view.peerName} has its own list on "${self.name}": the entries signed here do NOT apply to it (they go to the default list). Allow them in its own list with \`machine policy allow --peer ${view.peerName}\`\n`);
  } else if (edit.peersWithOwnList.length > 0) {
    o.say(`[warn] these peers have their own list and are NOT affected by this change: ${edit.peersWithOwnList.map(nameOf).join(', ')}\n`);
  }
  if (left.length > 0) {
    o.say(`[info] the ${left.length} entr${left.length === 1 ? 'y' : 'ies'} you did not pick will be marked declined on ${self.name}: ${view.peerName} reads them declined and the set is decided\n`);
  }

  // ----- y/N, then the LOCAL passphrase (once: no read of another machine here), then sign with the local key and install.
  await confirm(o, `Allow this on this machine: sign policy version ${body.version} with the local policy key and install it? [y/N] `, 'Nothing was signed or installed', `machine policy allow-set ${view.id.slice(0, 8)} ...`);
  const pair = await withPassphraseRetry(() => unlockLocalKey(configDir, mode.localPublicKey, o.prompt), (line) => o.say(`${line}\n`));
  o.say('Signing...\n');
  const signed = signPolicy(body, pair.privateKeyPkcs8, 'local');
  installPolicy(configDir, signed, { now: o.now() });
  o.say('[ok] installed on this machine; the daemon applies it within seconds\n');

  // ----- The mark: the entries that were not picked are declined (restricting; the policy above is what allows). A failure here is loud: the policy IS signed.
  let marked = false;
  const declined = left.map((p) => p.index);
  if (left.length > 0) {
    const sent = await resolveLocal(configDir, { id: view.id, declined });
    if (!sent.ok) {
      throw new Error(`the policy is signed and installed (version ${body.version}) but the set could not be marked on ${self.name}: ${resolveFailure(sent.reason, sent.message, self.name, view.id)}. The entries you picked are allowed; the others still wait in the set until it expires (or: \`machine policy deny-set ${view.id.slice(0, 8)}\` once this is fixed)`);
    }
    marked = true;
    o.say(`[ok] marked declined on ${self.name}: entries ${declined.join(', ')} (${view.peerName} reads them declined)\n`);
  }
  return { kind: 'signed', version: body.version, keyId: mode.localKeyId, set: view.id, picked: picked.indices, marked, declined: marked ? declined : [] };
}

export interface LocalDenySetOptions {
  setId: string;
  reason?: string;
  say: (text: string) => void;
}

export type LocalDenySetResult = { kind: 'denied'; set: string; name: string; state: string; reason?: string };

/** `machine policy deny-set`: restricting only (it signs nothing, grants nothing), so no key and no passphrase; the daemon of this machine resolves its own set. */
export async function runLocalDenySet(configDir: string, o: LocalDenySetOptions): Promise<LocalDenySetResult> {
  const self = exportMachineInfo(configDir);
  const sent = await resolveLocal(configDir, { id: o.setId, deny: true, ...(o.reason !== undefined ? { reason: o.reason } : {}) });
  if (!sent.ok) {
    if (sent.reason === 'bad-resolve' || sent.reason === 'ambiguous') {
      throw new UnresolvedReferenceError(`${self.name}: ${sent.message.replace(/\.?$/, '.')} Fix: machine requests (it lists the sets that wait, with their ids)`);
    }
    throw new Error(resolveFailure(sent.reason, sent.message, self.name, o.setId));
  }
  o.say(`[ok] denied the set "${sent.ack.name}" (${sent.ack.id.slice(0, 8)}) on ${self.name}: its caller reads "denied"${o.reason !== undefined ? ` with your reason (${JSON.stringify(o.reason)})` : ''} and \`machine batch-allow --wait\` exits 5. Nothing was allowed by it\n`);
  return { kind: 'denied', set: sent.ack.id, name: sent.ack.name, state: sent.ack.state, ...(o.reason !== undefined ? { reason: o.reason } : {}) };
}
