import { askRisk } from './callerAsk.js';
import { describeInput, inputEqual, type InputDeclaration } from './inputDeclaration.js';
import type { LifetimeInput } from './lifetime.js';
import type { ManifestEntry } from './manifest.js';
import { expandAliases, type CommandAlias } from './commandAlias.js';
import { effectiveTable, newProposals, proposalConflicts, usedProposals } from './aliasProposal.js';
import { entryExpansion, entryMatches, entryText, isTyped, matchDeny, type PolicyBody, type Shell } from './policy.js';
import { unallowableCommand } from './policyEdit.js';
import { hasAngleBracket } from './template.js';
import type { Platform } from './typedParams.js';

// What the ADMIN machine decides from a set that waits (allow-set-request.md, slice 2), with no I/O and no key: the status of every entry against its own
// record of the policy, the numbers or ids the owner picks, and the lifetime that is signed. Nothing here adds a right: the entries are signed in ONE policy by
// `nextPolicyBodyMany` and the admin signature (hard rule 4); the set is information that pre-fills that Allow.

export type SetEntryStatus = 'new' | 'renew' | 'already-allowed' | 'different' | 'refused' | 'declined';

export interface SetEntryPlan {
  /** 1-based position in the manifest (what `--entries` takes). */
  index: number;
  /** Display only. */
  id: string;
  shell: Shell;
  /** The exact command or the typed template, as it would be signed. */
  text: string;
  kind: 'exact' | 'typed';
  why?: string;
  /** The lifetime hint of the caller: at most one of the two. */
  times?: number;
  for?: string;
  /** `50 calls`, `30d`, `permanent` or `no hint`. */
  hintText: string;
  /** What the owner must see flagged in the hint (permanent, many calls, a long duration): asked by the caller, not decided by the owner. */
  flag?: string;
  stdin?: InputDeclaration;
  /** The entry allows MESSAGES to this actor, not a command. */
  actor?: string;
  /** The FULL line the text stands for, for a text that names command aliases, read with the table of the policy this machine signs (absent: no alias). */
  expanded?: string;
  /** The aliases of the text that the manifest only PROPOSES (the policy does not define them): `expanded` was read with the policy table plus them; signing this entry also signs them (#388). */
  proposed?: string[];
  status: SetEntryStatus;
  note?: string;
  /** Can be signed now: `new`, `renew`, `different`. */
  pickable: boolean;
}

/**
 * The status of every entry of a set against the policy this machine last signed for the target (`current`, the DEFAULT list is where an Allow writes).
 * `already-allowed` is skipped by the signature and cannot be picked; `renew` (an entry that expired) and `different` (the same command under another shell) can.
 * Exhaustion of a counter is known to the target only, so it shows as `renew-needed` there, not here.
 */
export function planSetEntries(entries: readonly ManifestEntry[], declined: readonly number[], current: PolicyBody | undefined, now: number, platform: Platform, proposals?: readonly CommandAlias[]): SetEntryPlan[] {
  return entries.map((e): SetEntryPlan => {
    const ask = { ...(e.times === undefined ? {} : { times: e.times }), ...(e.for === undefined ? {} : { for: e.for }) };
    const flag = askRisk(ask);
    const base: Omit<SetEntryPlan, 'status' | 'pickable' | 'note'> = {
      index: e.index,
      id: e.id,
      shell: e.shell,
      text: e.text,
      kind: e.kind,
      ...(e.why === undefined ? {} : { why: e.why }),
      ...(e.times === undefined ? {} : { times: e.times }),
      ...(e.for === undefined ? {} : { for: e.for }),
      hintText: e.times !== undefined ? `${e.times} ${e.times === 1 ? 'call' : 'calls'}` : (e.for ?? 'no hint'),
      ...(flag === undefined ? {} : { flag }),
      ...(e.stdin === undefined ? {} : { stdin: e.stdin }),
      ...(e.actor === undefined ? {} : { actor: e.actor }),
    };
    const policyTable = current?.aliases ?? [];
    // The table the entry is read with: the policy's, plus the definitions of the manifest for names it lacks. A name the policy defines with another text is a conflict.
    let table: readonly CommandAlias[] = policyTable;
    let line = e.text;
    let unknown: string | undefined;
    let proposed: string[] = [];
    let conflicted: string | undefined;
    if (e.aliases !== undefined) {
      const used = (proposals ?? []).filter((d) => e.aliases?.includes(d.name) === true);
      conflicted = proposalConflicts(used, policyTable)[0]?.name;
      table = effectiveTable(policyTable, proposals);
      proposed = newProposals(used, policyTable).map((d) => d.name);
      const r = expandAliases(e.text, table);
      if (r.ok) {
        line = r.text;
        base.expanded = r.text;
        if (proposed.length > 0) {
          base.proposed = proposed;
        }
      } else {
        unknown = r.alias ?? '<name>';
      }
    }
    const done = (status: SetEntryStatus, pickable: boolean, note?: string): SetEntryPlan => ({ ...base, status, pickable, ...(note === undefined ? {} : { note }) });
    if (declined.includes(e.index)) {
      return done('declined', false, 'the owner declined it');
    }
    if (unknown !== undefined) {
      return done('refused', false, `the command alias <@${unknown}> is not defined in the policy of this machine for the target (${current === undefined ? 'no policy on record' : 'the last one signed here'}): define it first with machine admin cmd-alias set <machine> ${unknown} "<text>", then send the manifest again; nothing can be signed before`);
    }
    if (conflicted !== undefined) {
      return done('refused', false, `the manifest defines <@${conflicted}> with another text than the policy of this machine has for the target: a changed meaning would widen every entry that uses it. Change it first with machine admin cmd-alias set <machine> ${conflicted} "<text>" (it shows every use), or ask the caller to fix its manifest; nothing can be signed before`);
    }
    const exact = e.aliases === undefined ? !hasAngleBracket(e.text) : e.kind === 'exact';
    // An alias that is only proposed is in no policy yet: the entry is matched and checked on the line it stands for.
    const asked = proposed.length > 0 ? line : e.text;
    const unallowable = exact ? unallowableCommand(e.shell, e.text, table) : undefined;
    if (unallowable !== undefined) {
      return done('refused', false, `this text can never be allowed: ${unallowable.message}`);
    }
    if (current !== undefined && exact && matchDeny(current, { shell: e.shell, command: asked }, platform) !== undefined) {
      return done('refused', false, 'blocked by the deny list of this machine: allowing it is not enough, remove the block first (machine admin block --remove)');
    }
    const list = current?.defaults ?? [];
    // An exact text is covered by an exact entry or by a typed entry that accepts it (`entryMatches`, the matcher of `authorize`); a typed text only by the same template.
    const same = list.filter((x) => (exact ? entryMatches(x, { shell: e.shell, command: asked }, platform, current?.aliases) : x.shell === e.shell && isTyped(x) && (entryExpansion(x, table)?.text ?? entryText(x)) === line));
    // An entry says either "run this" or "message actor X": the same text cannot be both, so the signature would be refused.
    const other = same.find((x) => x.actor !== e.actor);
    if (other !== undefined && !same.some((x) => x.actor === e.actor)) {
      const use = other.actor === undefined ? 'a command' : `a message to actor "${other.actor}"`;
      return done('refused', false, `this text is already allowed as ${use}: remove it first (machine admin allow <machine> --remove), then send the manifest again`);
    }
    if (same.length > 0) {
      const live = same.find((x) => x.limits?.expiresAt === undefined || x.limits.expiresAt >= now);
      if (live !== undefined && !inputEqual(live.input, e.stdin)) {
        const rule = (input: InputDeclaration | undefined): string => (input === undefined ? 'no stdin' : describeInput(input));
        return done('different', true, `this text is allowed on this machine with ${rule(live.input)}, the manifest declares ${rule(e.stdin)}: picking it signs the entry with the input rule the caller declared`);
      }
      if (live !== undefined) {
        return done('already-allowed', false, 'already allowed on this machine: nothing to sign for it (an entry that is used up is renewed with `machine admin allow <machine> --renew`)');
      }
      return done('renew', true, 'an entry for this text exists but it expired: signing it again renews it');
    }
    if (exact) {
      const shells = [...new Set(list.filter((x) => !isTyped(x) && entryExpansion(x, current?.aliases)?.text === line && x.shell !== e.shell && x.actor === e.actor).map((x) => x.shell))];
      if (shells.length > 0) {
        return done('different', true, `the same command is allowed for the shell ${shells.join(', ')}, not for "${e.shell}": picking it adds an entry for "${e.shell}"`);
      }
    }
    return done('new', true);
  });
}

/** One definition the set proposes, as a row the owner ticks like an entry (D-alias-as-entry-row). */
export interface AliasPlan {
  name: string;
  text: string;
  /** The entries (1-based) whose text names it, ticked or not, allowed already or not. */
  usedBy: number[];
  /** `new`: the policy lacks it. `conflict`: the policy defines it with ANOTHER text (changing a meaning widens existing entries silently: not tickable). */
  status: 'new' | 'conflict';
  pickable: boolean;
  note?: string;
}

/**
 * The definitions a set proposes that are still a decision: the policy lacks them (`new`, tickable alone or with the entries that use it) or defines them with another text
 * (`conflict`, not tickable, with the fix). A name the policy already defines with the same text is omitted: nothing to sign. Sorted by name.
 */
export function planSetAliases(entries: readonly ManifestEntry[], proposals: readonly CommandAlias[] | undefined, current: PolicyBody | undefined): AliasPlan[] {
  const table = current?.aliases ?? [];
  const conflicts = new Map(proposalConflicts(proposals, table).map((c) => [c.name, c.current]));
  const fresh = new Set(newProposals(proposals, table).map((d) => d.name));
  return [...(proposals ?? [])]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((d): AliasPlan[] => {
      const usedBy = entries.filter((e) => e.aliases?.includes(d.name) === true).map((e) => e.index);
      if (fresh.has(d.name)) {
        return [{ name: d.name, text: d.text, usedBy, status: 'new', pickable: true }];
      }
      if (!conflicts.has(d.name)) {
        return [];
      }
      return [{ name: d.name, text: d.text, usedBy, status: 'conflict', pickable: false, note: `the policy of this machine for the target defines <@${d.name}> as ${JSON.stringify(conflicts.get(d.name))}: a changed meaning would widen every entry that uses it. Change it first with machine admin cmd-alias set <machine> ${d.name} "<text>" (it shows every use), or ask the caller to fix its manifest` }];
    });
}

/**
 * The definitions to sign (#388, D-alias-as-entry-row): the ones the owner ticked (`explicit` names, an alias is allowable alone, with no entry) plus the ones a picked entry
 * uses (an entry cannot be signed without its definition), sorted by name. A name the set does not propose, or the policy already defines, is never added.
 */
export function aliasesToSign(plan: readonly SetEntryPlan[], picked: readonly number[], proposals: readonly CommandAlias[] | undefined, explicit: readonly string[] = []): CommandAlias[] {
  const chosen = plan.filter((p) => picked.includes(p.index));
  return usedProposals([...chosen.map((p) => p.proposed), explicit], proposals, undefined);
}

type AliasPickResult = { ok: true; names: string[] } | { ok: false; message: string };

/** `--aliases flow,sbx` (or `<@flow>`): every name must be a definition of the set that can be signed; a typo or a conflict refuses the whole choice, nothing is guessed. */
export function parseAliasPick(text: string, rows: readonly AliasPlan[]): AliasPickResult {
  const no = (message: string): AliasPickResult => ({ ok: false, message });
  const tokens = text.split(',').map((t) => t.trim().replace(/^<@(.*)>$/, '$1'));
  if (tokens.some((t) => t === '')) {
    return no('--aliases needs alias names separated by commas, for example --aliases flow,sbx (`machine requests <machine>` lists the aliases a set proposes)');
  }
  const names: string[] = [];
  for (const t of tokens) {
    const row = rows.find((r) => r.name === t);
    if (row === undefined) {
      return no(`the set does not propose <@${t}>${rows.length === 0 ? ' (it proposes no alias that is left to sign)' : `: it proposes ${rows.map((r) => `<@${r.name}>`).join(', ')}`}`);
    }
    if (!row.pickable) {
      return no(`<@${t}> cannot be picked${row.note === undefined ? '' : ` (${row.note})`}`);
    }
    if (!names.includes(t)) {
      names.push(t);
    }
  }
  return { ok: true, names };
}

type PickResult = { ok: true; indices: number[] } | { ok: false; message: string };

/**
 * The entries the owner picks: numbers (`3`), ranges (`2-4`) and entry ids (`flow-show`), separated by commas. Every token names an entry that can be signed:
 * a typo, a number out of range or an entry that cannot be picked refuses the whole choice (nothing is guessed, nothing is signed).
 */
export function parsePick(text: string, plan: readonly SetEntryPlan[]): PickResult {
  const count = plan.length;
  const no = (message: string): PickResult => ({ ok: false, message });
  const tokens = text.split(',').map((t) => t.trim());
  if (tokens.length === 0 || tokens.some((t) => t === '')) {
    return no(`--entries needs entry numbers or ids separated by commas, for example --entries 1,3 or --entries flow-show (the entries are 1 to ${count})`);
  }
  const chosen = new Set<number>();
  const add = (n: number, token: string): PickResult | undefined => {
    const item = plan[n - 1];
    if (item === undefined) {
      return no(`there is no entry ${String(n)} in "${token}": the set has ${count} entries (1 to ${count})`);
    }
    if (!item.pickable) {
      return no(`entry ${item.index} (${item.id}) cannot be picked: it is ${item.status === 'already-allowed' ? 'already allowed' : item.status}${item.note === undefined ? '' : ` (${item.note})`}`);
    }
    chosen.add(n);
    return undefined;
  };
  for (const token of tokens) {
    const range = /^(\d{1,3})-(\d{1,3})$/.exec(token);
    if (range !== null) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from > to) {
        return no(`"${token}" is a range that goes backwards: write it as ${to}-${from}`);
      }
      for (let n = from; n <= to; n++) {
        const refused = add(n, token);
        if (refused !== undefined) {
          return refused;
        }
      }
    } else if (/^\d{1,3}$/.test(token)) {
      const refused = add(Number(token), token);
      if (refused !== undefined) {
        return refused;
      }
    } else {
      const found = plan.find((p) => p.id === token);
      if (found === undefined) {
        return no(`"${token}" is neither an entry number nor an entry id of this set (ids: ${plan.map((p) => p.id).join(', ')})`);
      }
      const refused = add(found.index, token);
      if (refused !== undefined) {
        return refused;
      }
    }
  }
  return { ok: true, indices: [...chosen].sort((a, b) => a - b) };
}

/** What the owner asked to sign from a set: the entries he names, every entry that can be signed, or the proposed aliases alone (no entry). */
export type SetPickAction = { kind: 'entries'; text: string } | { kind: 'all' } | { kind: 'aliases' };

/** The pick of the action over the plan: `entries` is parsed (and refused with the cause), `all` is every entry that can be signed, `aliases` picks no entry. */
export function pickSetEntries(action: SetPickAction, plan: readonly SetEntryPlan[]): PickResult {
  if (action.kind === 'entries') {
    return parsePick(action.text, plan);
  }
  if (action.kind === 'aliases') {
    return { ok: true, indices: [] };
  }
  const indices = plan.filter((p) => p.pickable).map((p) => p.index);
  if (indices.length === 0) {
    return { ok: false, message: `nothing in this set can be signed: ${plan.map((p) => `${p.index} ${p.status}${p.status === 'refused' && p.note !== undefined ? ` (${p.note})` : ''}`).join(', ')}` };
  }
  return { ok: true, indices };
}

export type SetLifetime ={ ok: true; input: LifetimeInput; source: 'hint' | 'chosen' } | { ok: false; message: string };

/**
 * The lifetime that is signed for one entry. A flag of the owner (`--times`, `--for`, `--until`) wins for every picked entry and is `chosen`; else the hint of
 * the caller is the default and is said (`hint`). No hint and no flag: NO lifetime is invented (never permanent by default), the owner is told the flags.
 */
export function setEntryLifetime(entry: Pick<SetEntryPlan, 'index' | 'id' | 'times' | 'for' | 'text'>, flags: LifetimeInput): SetLifetime {
  if (flags.times !== undefined || flags.for !== undefined || flags.until !== undefined) {
    return { ok: true, input: { ...(flags.times === undefined ? {} : { times: flags.times }), ...(flags.for === undefined ? {} : { for: flags.for }), ...(flags.until === undefined ? {} : { until: flags.until }) }, source: 'chosen' };
  }
  if (entry.times !== undefined) {
    return { ok: true, input: { times: String(entry.times) }, source: 'hint' };
  }
  if (entry.for !== undefined) {
    return { ok: true, input: { for: entry.for }, source: 'hint' };
  }
  return { ok: false, message: `entry ${entry.index} (${entry.id}: ${JSON.stringify(entry.text)}) carries no lifetime hint and you chose none: say how long it is allowed with --times <n>, --for <duration> or --until <date> (--for permanent says explicitly that it never expires). Nothing was signed` };
}

/** The stdin rule of an entry as the owner reads it. */
export const describeEntryInput = (input: InputDeclaration): string => describeInput(input);
