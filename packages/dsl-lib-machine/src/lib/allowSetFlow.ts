import { MAX_DOCUMENT_BYTES, canonicalize, effectiveTable, nextPolicyBody, nextPolicyBodyMany, parseLifetime, withAddedAliases, type Json, type LifetimeInput, type LifetimeLimits } from '@wadeck-app/machine-webcrypto';
import type { CommandAlias, InputDeclaration, PolicyBody, PolicyEntry } from '@wadeck-app/machine-core';
import { stagedApi, withFailureReport } from './adminFailure.js';
import type { BatchRow } from './batchAllow.js';
import { assertBase, assertChange, assertPinnedKey, checkDelivery, entryOf, postSigned, prunedOf, signDocuments, trackSigning, withSignerOrKey, type ReadOptions, type AllowApi, type AllowContext, type AllowResult, type PrunedEntry } from './allowFlow.js';
import { freshContext } from './policyReadFlow.js';

// The Allow of a SET of commands, without React (allow-set-request.md, slice 3). A caller asked for several commands in one request; the owner ticks the entries it accepts and ONE
// policy is signed for them here, in the browser, with the admin key (one unlock, one version, hard rule 4): exactly what `machine admin allow-set <machine> <set> --entries ...` signs.
// The set grants NOTHING by itself: the entries come from the text the admin machine parsed (never a field the target computed), the page shows them as they are signed, and only the
// signed policy adds a right. After the policy is delivered, the entries the owner did not tick are marked declined on the machine that holds the set (restricting, no signature).
//
//   1. context   (sensitive GET /allow/<machine>, after the PIN): the policy the next one is edited from, verified here against the pinned admin key.
//   2. prepare   (no secret): every refusal that needs no key, for the WHOLE selection: a text, a base, a lifetime, the list limit, the sealed size.
//   3. sign      (passphrase or the key held in this page): ONE policy and its inbox document, then the key is locked or kept by the holder as for any Allow.
//   4. post      (sensitive POST /allow): only signed documents. Then POST /allow-sets/resolve marks what was not ticked.

/** One entry of a set as the page shows it (the backend `SetEntryRow`: the manifest entry as the admin machine parsed it, and its status against the policy). */
export interface AllowSetEntry {
  /** 1-based position in the manifest. */
  index: number;
  /** Display only. */
  id: string;
  shell: string;
  /** The exact command or the typed template, as it would be signed. */
  text: string;
  kind: 'exact' | 'typed';
  /** The FULL line a text with a command alias stands for (absent: no alias). */
  expanded?: string;
  /** The aliases of the text that the set only PROPOSES (the policy does not define them yet): ticking the entry also signs their definitions (#388). */
  proposed?: string[];
  why?: string;
  times?: number;
  for?: string;
  hintText: string;
  flag?: string;
  stdin?: InputDeclaration;
  /** The entry allows MESSAGES to this actor, not a command; `actorLine` says it in words with its start command. */
  actor?: string;
  actorLine?: string;
  status: 'new' | 'renew' | 'already-allowed' | 'different' | 'refused' | 'declined';
  note?: string;
  pickable: boolean;
  selected: boolean;
}

/** One set as the page shows it (the backend `SetRow`). */
export interface AllowSet {
  id: string;
  name: string;
  tool?: string;
  peer: string;
  peerText: string;
  digest: string;
  why?: string;
  secondsLeft: number;
  /** Seconds between the ask and the moment the page got the set (absent: an older module backend): the unified table sorts on it. */
  askedSecondsAgo?: number;
  machine: { uuid: string; name: string };
  entries: AllowSetEntry[];
  /** The definitions the set proposes that an entry uses, in full, with the entries (1-based) that use them. A proposal grants nothing: only the policy the owner signs defines an alias. */
  proposedAliases?: ProposedAlias[];
  lookNote: string;
  statusNote?: string;
  /** Set when the machine that holds the set did not answer (MACH-250): `pending-delivery`, this machine asked and the machine has not answered yet; `as-of`, the last time it was known to hold the set (epoch seconds, this machine's clock). Absent: read live. */
  provenance?: { kind: 'pending-delivery' | 'as-of'; at: number };
}

/** One definition the set proposes, a row of the list like an entry (D-alias-as-entry-row): tickable alone, or with the entries that use it. */
export interface ProposedAlias {
  name: string;
  text: string;
  /** The entries (1-based) whose text names it, ticked or not (an already allowed one is not listed on the page, its number stays). */
  usedBy: number[];
  /** False: the policy defines the name with another text, it cannot be signed from here (`note` has the fix). */
  pickable: boolean;
  note?: string;
}

/** The lifetime of the signed entries: the hint each entry carries (as the caller asked, shown on the card), or one lifetime the owner chose for all. */
export type SetLifetime = { mode: 'hints' } | { mode: 'chosen'; flags: LifetimeInput };

export type EntryLimits = { ok: true; limits: LifetimeLimits | undefined; source: 'hint' | 'chosen' } | { ok: false; message: string };

const named = (e: Pick<AllowSetEntry, 'index' | 'id' | 'text'>): string => `entry ${e.index} (${e.id}: ${JSON.stringify(e.text)})`;

/**
 * The limits one entry is signed with. `chosen`: the lifetime of the owner, for every ticked entry. `hints`: the hint of the caller, parsed by the same code as the CLI flags; an entry
 * with no hint is refused (a lifetime is never invented, never permanent by default) with the way out.
 */
export function entryLimits(entry: Pick<AllowSetEntry, 'index' | 'id' | 'text' | 'times' | 'for'>, lifetime: SetLifetime, now: number): EntryLimits {
  try {
    if (lifetime.mode === 'chosen') {
      return { ok: true, limits: parseLifetime(lifetime.flags, now), source: 'chosen' };
    }
    if (entry.times !== undefined) {
      return { ok: true, limits: parseLifetime({ times: String(entry.times) }, now), source: 'hint' };
    }
    if (entry.for === 'permanent') {
      return { ok: true, limits: undefined, source: 'hint' };
    }
    if (entry.for !== undefined) {
      return { ok: true, limits: parseLifetime({ for: entry.for }, now), source: 'hint' };
    }
  } catch (e) {
    return { ok: false, message: `${named(entry)}: the lifetime is not valid (${(e as Error).message}). Choose "Same for all" and a lifetime, or untick it. Nothing was signed` };
  }
  return { ok: false, message: `${named(entry)} carries no lifetime hint and you chose none: choose "Same for all" and say how long it is allowed, or untick it (a lifetime is never invented). Nothing was signed` };
}

/** The entries the owner still has something to decide on: the ones already in force are not listed in the Requests table (they belong to Allowed and the history). The numbers stay the original ones. */
export const entriesLeft = (entries: readonly AllowSetEntry[]): AllowSetEntry[] => entries.filter((e) => e.status !== 'already-allowed');

/** `Partly allowed (n of m)` for a set that waits and some of whose entries are already in force (machine-core lifeStatus.ts); undefined when none or all of them are. */
export function partlyAllowed(entries: readonly AllowSetEntry[]): { done: number; of: number } | undefined {
  const done = entries.filter((e) => e.status === 'already-allowed').length;
  return done > 0 && done < entries.length ? { done, of: entries.length } : undefined;
}

export interface SetSelection {
  /** The ticked entries that can be signed, in the order of the manifest. */
  picked: AllowSetEntry[];
  /** The entries that could be signed and were not ticked: marked declined once the policy is delivered (the caller reads them declined). */
  toDecline: number[];
}

export function selectionOf(entries: readonly AllowSetEntry[], ticked: ReadonlySet<number>): SetSelection {
  return { picked: entries.filter((e) => e.pickable && ticked.has(e.index)), toDecline: entries.filter((e) => e.pickable && !ticked.has(e.index)).map((e) => e.index) };
}

/**
 * The definitions to sign: those of the aliases the ticked entries use (an entry cannot be signed without its definition) plus the ones the owner ticked itself (`explicit`: an
 * alias is allowable alone, with no entry), sorted by name. A name the set does not propose or that cannot be signed is never added.
 */
export function aliasesOfSelection(set: Pick<AllowSet, 'proposedAliases'>, picked: readonly Pick<AllowSetEntry, 'proposed'>[], explicit: Iterable<string> = []): CommandAlias[] {
  const wanted = new Set([...picked.flatMap((e) => e.proposed ?? []), ...explicit]);
  return (set.proposedAliases ?? []).filter((a) => a.pickable && wanted.has(a.name)).map((a) => ({ name: a.name, text: a.text })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export interface AliasTicks {
  /** The names signed with this selection: ticked by the owner, or used by a ticked entry. */
  signed: ReadonlySet<string>;
  /** The ticked entries that use each locked name: it stays ticked while any of them is (the tooltip says which). */
  lockedBy: ReadonlyMap<string, number[]>;
}

/** What the rows of the aliases show: an alias a ticked entry uses is ticked and locked; one the owner ticked alone is free; one that cannot be signed is never signed. */
export function aliasTicks(set: Pick<AllowSet, 'proposedAliases' | 'entries'>, ticked: ReadonlySet<number>, explicit: ReadonlySet<string>): AliasTicks {
  const pickedIndexes = new Set(selectionOf(set.entries, ticked).picked.map((e) => e.index));
  const signed = new Set<string>();
  const lockedBy = new Map<string, number[]>();
  for (const a of set.proposedAliases ?? []) {
    if (!a.pickable) {
      continue;
    }
    const by = a.usedBy.filter((i) => pickedIndexes.has(i));
    if (by.length > 0) {
      lockedBy.set(a.name, by);
    }
    if (by.length > 0 || explicit.has(a.name)) {
      signed.add(a.name);
    }
  }
  return { signed, lockedBy };
}

export interface PreparedSet {
  body: PolicyBody;
  /** The definitions this body adds to the table of command aliases (#388). */
  addedAliases: CommandAlias[];
  fromVersion: number;
  toVersion: number;
  added: PolicyEntry[];
  /** Entries replaced by a renewal. */
  renewed: number;
  /** Ticked entries left out because the list already holds them. */
  skipped: number;
  prunedExpired: number;
  prunedEntries: PrunedEntry[];
  defaultCount: number;
  peersWithOwnList: string[];
  /** Entries signed with the hint of the caller, and with the lifetime the owner chose. */
  fromHint: number;
  chosen: number;
  /** `policy size: 11.6 of 64 KiB sealed (18 percent)`, shown at every signing like the CLI does. */
  sizeLine: string;
  sizeWarning?: string;
}

// Sealed document: base64url of version(1) + ephemeral key(32) + nonce(12) + ciphertext + tag(16) around the signed body, in an envelope of about 330 bytes (machine-core
// policyBudget.ts sealedSizeEstimate, which the CLI uses; the browser has no copy of it, so this is an upper bound of the same arithmetic).
const SEAL_FIXED_BYTES = 1 + 32 + 12 + 16;
const SIGNATURE_CHARS = 86;
const ENVELOPE_BYTES = 330;
const SIZE_WARNING_PERCENT = 80;

function sizeOf(body: PolicyBody, machineName: string): { line: string; warning?: string } {
  const clear = new TextEncoder().encode(canonicalize({ body, signature: 'x'.repeat(SIGNATURE_CHARS) } as unknown as Json)).length;
  const bytes = Math.ceil(((SEAL_FIXED_BYTES + clear) * 4) / 3) + ENVELOPE_BYTES;
  const percent = Math.round((bytes / MAX_DOCUMENT_BYTES) * 100);
  const line = `policy size: ${(bytes / 1024).toFixed(1)} of ${MAX_DOCUMENT_BYTES / 1024} KiB sealed (${percent} percent)`;
  if (bytes > MAX_DOCUMENT_BYTES) {
    throw new Error(`the policy for "${machineName}" would be about ${bytes} bytes sealed, the limit is ${MAX_DOCUMENT_BYTES} (${line}): tick fewer entries, or remove entries you no longer need on the Allowed page (machine admin allow ${machineName} --list shows them). Nothing was signed`);
  }
  if (bytes * 100 >= MAX_DOCUMENT_BYTES * SIZE_WARNING_PERCENT) {
    return { line, warning: `The policy for "${machineName}" is at ${percent} percent of the ${MAX_DOCUMENT_BYTES} bytes a sealed document may hold: remove entries you no longer need on the Allowed page before it no longer fits.` };
  }
  return { line };
}

/**
 * Everything that can be refused without a key, for the WHOLE selection: nothing is signed when one entry is refused (a text the policy cannot hold, a lifetime, a base the pinned key
 * did not sign, a list over its limit, a sealed size over the cap). Throws a sentence that names the entry and the way out.
 */
export async function prepareSetAllow(context: AllowContext, picked: readonly AllowSetEntry[], lifetime: SetLifetime, now: number, addAliases?: readonly CommandAlias[]): Promise<PreparedSet> {
  if (picked.length === 0 && (addAliases ?? []).length === 0) {
    throw new Error('tick at least one entry or one alias that can be signed (an entry that is already allowed, declined or refused cannot be ticked), or use Deny to refuse the whole set. Nothing was signed');
  }
  const entries: PolicyEntry[] = [];
  // The entries are built with the table they are signed with: the one of the policy plus the definitions this body adds (#388).
  const table = effectiveTable(context.current?.body.aliases, addAliases);
  let fromHint = 0;
  let chosen = 0;
  for (const e of picked) {
    try {
      assertChange(e.shell, e.text);
    } catch (err) {
      throw new Error(`${named(e)}: ${(err as Error).message}. Untick it, or ask the caller to fix its manifest. Nothing was signed`);
    }
    const limits = entryLimits(e, lifetime, now);
    if (!limits.ok) {
      throw new Error(limits.message);
    }
    if (limits.source === 'hint') {
      fromHint += 1;
    } else {
      chosen += 1;
    }
    try {
      entries.push(entryOf(e.shell, e.text, undefined, limits.limits === undefined ? undefined : { ...limits.limits }, e.stdin, e.kind === 'typed', table, e.actor));
    } catch (err) {
      throw new Error(`${named(e)}: ${(err as Error).message}. Untick it, or ask the caller to fix its manifest. Nothing was signed`);
    }
  }
  await assertBase(context);
  const { current } = context;
  const edit = ((): ReturnType<typeof nextPolicyBodyMany> => {
    const ctx = { target: context.target.uuid, adminKeyId: context.adminKeyId, now, machineName: context.target.name };
    try {
      return nextPolicyBodyMany(current?.body, ctx, entries, addAliases);
    } catch (err) {
      // The definitions (a conflict with the table, the limit of 32) are refused before any entry is looked at: their sentence is the answer.
      const start = withAddedAliases(current?.body, ctx, addAliases).start;
      // Name the entry that the policy refuses: the batch edit only knows the text, the owner reads entry numbers.
      for (const [i, entry] of entries.entries()) {
        try {
          nextPolicyBody(start, ctx, { kind: 'allow', entry });
        } catch (one) {
          const e = picked[i] as AllowSetEntry;
          throw new Error(`${named(e)}: ${(one as Error).message}. Untick it, or ask the caller to fix its manifest. Nothing was signed`);
        }
      }
      throw err;
    }
  })();
  if (!edit.changed) {
    throw new Error(`the ticked ${addAliases !== undefined && addAliases.length > 0 ? 'entries are already allowed and the ticked aliases already defined' : 'entries are already allowed'} on "${context.target.name}": nothing to sign. Mark the set from the Deny button if the caller should not wait for it`);
  }
  const size = sizeOf(edit.body, context.target.name);
  return {
    body: edit.body,
    addedAliases: edit.addedAliases,
    fromVersion: edit.body.baseVersion,
    toVersion: edit.body.version,
    added: edit.added,
    renewed: edit.renewed.length,
    skipped: edit.skipped.length,
    prunedExpired: edit.prunedExpired,
    prunedEntries: prunedOf(edit.prunedEntries),
    defaultCount: edit.body.defaults.length,
    peersWithOwnList: edit.peersWithOwnList,
    fromHint,
    chosen,
    sizeLine: size.line,
    ...(size.warning !== undefined ? { sizeWarning: size.warning } : {}),
  };
}

const unexpected = (what: string): Error => new Error(`the module backend sent an unexpected answer for ${what}: the page and the module are not the same version: update the machine module (\`app-core-cli update\`) and reload the page`);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface ResolveInput {
  /** The set id. */
  id: string;
  /** `self` for this machine (no "machine" field is sent), else the uuid of the machine that holds the set. */
  machineRef: string;
  /** The entries the owner did not tick (marks them declined). */
  declined?: number[];
  /** Ends the whole set: the caller reads `denied` with the reason. */
  deny?: boolean;
  reason?: string;
}

export interface ResolveAnswer {
  ok: true;
  id: string;
  name: string;
  state: string;
  declined: number[];
  /** The set is resolved but the line that records its end could not be written on the machine that holds it. */
  auditWarning?: string;
}

/** Restricting: no signature, no passphrase, but sensitive (the app-core PIN) like the Deny of a held request. `pinAsked`: the caller (the Deny form) asked it already. */
export async function resolveSet(api: AllowApi, input: ResolveInput, options: { pinAsked?: boolean } = {}): Promise<ResolveAnswer> {
  if (options.pinAsked !== true) {
    await api.elevate();
  }
  const answer = await api.post('/allow-sets/resolve', {
    id: input.id,
    ...(input.machineRef === 'self' ? {} : { machine: input.machineRef }),
    ...(input.declined !== undefined ? { declined: input.declined } : {}),
    ...(input.deny === true ? { deny: true } : {}),
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
  });
  if (!isObject(answer) || answer['ok'] !== true || typeof answer['id'] !== 'string' || typeof answer['name'] !== 'string' || typeof answer['state'] !== 'string' || !Array.isArray(answer['declined'])) {
    throw unexpected('the resolve of the set');
  }
  return answer as unknown as ResolveAnswer;
}

export type MarkOutcome = { status: 'none' } | { status: 'marked'; declined: number[] } | { status: 'failed'; message: string; declined: number[] };

/** After the policy was delivered: marks the entries that were not ticked as declined. A failure here is an outcome, never a throw: the policy IS signed and stays signed. */
export async function markDeclined(api: AllowApi, input: { id: string; machineRef: string; declined: number[] }): Promise<MarkOutcome> {
  if (input.declined.length === 0) {
    return { status: 'none' };
  }
  try {
    await resolveSet(api, { id: input.id, machineRef: input.machineRef, declined: input.declined });
    return { status: 'marked', declined: input.declined };
  } catch (e) {
    return {
      status: 'failed',
      declined: input.declined,
      message: `The policy is signed, but the entries you did not tick (${input.declined.join(', ')}) could not be marked declined: ${(e as Error).message}. The entries you ticked are allowed once the policy is installed; the others stay in the set until it expires. Mark them again, or run \`machine requests <machine>\` there to read the set`,
    };
  }
}

export interface SetAllowInput {
  setId: string;
  /** `self` or the uuid of the machine that holds the set (what the resolve names). */
  machineRef: string;
  picked: readonly AllowSetEntry[];
  toDecline: number[];
  lifetime: SetLifetime;
  /** The definitions the picked entries use (`aliasesOfSelection`): signed in the same body. */
  aliases?: readonly CommandAlias[];
}

export interface SetAllowOutcome {
  result: AllowResult;
  mark: MarkOutcome;
  prepared: PreparedSet;
}

/**
 * Unlock the admin key with `passphrase` (null: the key held in this page), sign ONE policy for the ticked entries (and its inbox document for another machine), post the signed
 * documents, then mark the entries that were not ticked as declined. Throws with the sentence of whoever refused BEFORE the post (the text, the base, the passphrase, the daemon);
 * a refusal leaves ONE audit line (decision 125). A mark that fails after the delivery is an outcome (`mark.status === 'failed'`), not a throw.
 */
export function signAndSubmitSet(api: AllowApi, context: AllowContext, input: SetAllowInput, passphrase: string | null, now: number, onSigned?: () => void, options: ReadOptions = { onCopy: false }): Promise<SetAllowOutcome> {
  return trackSigning(() =>
    withFailureReport(api, { action: 'allow', target: { uuid: context.target.uuid, name: context.target.name } }, async (at) => {
      const staged = stagedApi(api, at);
      // Before any key: what needs neither the key nor the network (the texts, the lifetimes, the delivery path). The base it is built on is read from the target below.
      await prepareSetAllow(context, input.picked, input.lifetime, now, input.aliases);
      const check = await checkDelivery(context);
      // ONE unlock (MACH-174): the key signs the policy-read, the set is built on the base read from the target, then the key signs the policy.
      const signed = await withSignerOrKey(staged, passphrase, context, async (key) => {
        assertPinnedKey(key, context);
        const fresh = await freshContext(staged, key, context, options);
        const built = await prepareSetAllow(fresh.context, input.picked, input.lifetime, now, input.aliases);
        at('sign');
        return { prepared: built, body: await signDocuments(key, fresh.context, built.body, now, check), notes: fresh.notes, context: fresh.context };
      });
      const { prepared, body } = signed;
      // The signature is made and the key is locked: the one event of the progress that happens before the network.
      onSigned?.();
      const posted = await postSigned(staged, signed.context, body);
      const pruned: AllowResult = prepared.prunedExpired === 0 ? posted : { ...posted, prunedExpired: prepared.prunedExpired, prunedEntries: prepared.prunedEntries };
      const result: AllowResult = signed.notes.length === 0 ? pruned : { ...pruned, readNotes: signed.notes };
      const mark = await markDeclined(api, { id: input.setId, machineRef: input.machineRef, declined: input.toDecline });
      return { result, mark, prepared };
    }),
  );
}

/** The entries a set starts with ticked (the same the card starts from): the ones the page proposes (`selected`: new, pickable). Renewals and other shells are not default-ticked. */
export const defaultTicks = (set: Pick<AllowSet, 'entries'>): ReadonlySet<number> => new Set(set.entries.filter((e) => e.selected).map((e) => e.index));

/** One entry of a set as a row of a batch Allow (`groupSelection`): signed in the one policy of its machine with the singles. */
export function entryAsBatchRow(set: Pick<AllowSet, 'id' | 'machine'> & Partial<Pick<AllowSet, 'entries' | 'proposedAliases'>>, e: AllowSetEntry): BatchRow {
  const defs = aliasesOfSelection(set, [e]);
  return { id: `${set.id}#${e.index}`, machine: set.machine, shell: e.shell, command: e.text, ...(e.expanded === undefined ? {} : { expanded: e.expanded }), ...(e.kind === 'typed' ? { typed: true } : {}), ...(e.stdin !== undefined ? { input: e.stdin } : {}), ...(e.actor === undefined ? {} : { actor: e.actor }), ...(e.actorLine === undefined ? {} : { actorLine: e.actorLine }), ...(defs.length === 0 ? {} : { aliasDefs: defs }) };
}
