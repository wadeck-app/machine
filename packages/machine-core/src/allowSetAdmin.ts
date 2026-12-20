import { askRisk } from './callerAsk.js';
import { describeInput, inputEqual, type InputDeclaration } from './inputDeclaration.js';
import type { LifetimeInput } from './lifetime.js';
import type { ManifestEntry } from './manifest.js';
import { expandAliases } from './commandAlias.js';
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
  /** The FULL line the text stands for, for a text that names command aliases, read with the table of the policy this machine signs (absent: no alias). */
  expanded?: string;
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
export function planSetEntries(entries: readonly ManifestEntry[], declined: readonly number[], current: PolicyBody | undefined, now: number, platform: Platform): SetEntryPlan[] {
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
    };
    const table = current?.aliases ?? [];
    let line = e.text;
    let unknown: string | undefined;
    if (e.aliases !== undefined) {
      const r = expandAliases(e.text, table);
      if (r.ok) {
        line = r.text;
        base.expanded = r.text;
      } else {
        unknown = r.alias ?? '<name>';
      }
    }
    const done = (status: SetEntryStatus, pickable: boolean, note?: string): SetEntryPlan => ({ ...base, status, pickable, ...(note === undefined ? {} : { note }) });
    if (declined.includes(e.index)) return done('declined', false, 'the owner declined it');
    if (unknown !== undefined) {
      return done('refused', false, `the command alias <@${unknown}> is not defined in the policy of this machine for the target (${current === undefined ? 'no policy on record' : 'the last one signed here'}): define it first with machine admin cmd-alias set <machine> ${unknown} "<text>", then send the manifest again; nothing can be signed before`);
    }
    const exact = e.aliases === undefined ? !hasAngleBracket(e.text) : e.kind === 'exact';
    const unallowable = exact ? unallowableCommand(e.shell, e.text, table) : undefined;
    if (unallowable !== undefined) return done('refused', false, `this text can never be allowed: ${unallowable.message}`);
    if (current !== undefined && exact && matchDeny(current, { shell: e.shell, command: e.text }, platform) !== undefined) {
      return done('refused', false, 'blocked by the deny list of this machine: allowing it is not enough, remove the block first (machine admin block --remove)');
    }
    const list = current?.defaults ?? [];
    // An exact text is covered by an exact entry or by a typed entry that accepts it (`entryMatches`, the matcher of `authorize`); a typed text only by the same template.
    const same = list.filter((x) => (exact ? entryMatches(x, { shell: e.shell, command: e.text }, platform, current?.aliases) : x.shell === e.shell && isTyped(x) && (entryExpansion(x, table)?.text ?? entryText(x)) === line));
    if (same.length > 0) {
      const live = same.find((x) => x.limits?.expiresAt === undefined || x.limits.expiresAt >= now);
      if (live !== undefined && !inputEqual(live.input, e.stdin)) {
        const rule = (input: InputDeclaration | undefined): string => (input === undefined ? 'no stdin' : describeInput(input));
        return done('different', true, `this text is allowed on this machine with ${rule(live.input)}, the manifest declares ${rule(e.stdin)}: picking it signs the entry with the input rule the caller declared`);
      }
      if (live !== undefined) return done('already-allowed', false, 'already allowed on this machine: nothing to sign for it (an entry that is used up is renewed with `machine admin allow <machine> --renew`)');
      return done('renew', true, 'an entry for this text exists but it expired: signing it again renews it');
    }
    if (exact) {
      const shells = [...new Set(list.filter((x) => !isTyped(x) && entryExpansion(x, current?.aliases)?.text === line && x.shell !== e.shell).map((x) => x.shell))];
      if (shells.length > 0) return done('different', true, `the same command is allowed for the shell ${shells.join(', ')}, not for "${e.shell}": picking it adds an entry for "${e.shell}"`);
    }
    return done('new', true);
  });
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
    if (item === undefined) return no(`there is no entry ${String(n)} in "${token}": the set has ${count} entries (1 to ${count})`);
    if (!item.pickable) return no(`entry ${item.index} (${item.id}) cannot be picked: it is ${item.status === 'already-allowed' ? 'already allowed' : item.status}${item.note === undefined ? '' : ` (${item.note})`}`);
    chosen.add(n);
    return undefined;
  };
  for (const token of tokens) {
    const range = /^(\d{1,3})-(\d{1,3})$/.exec(token);
    if (range !== null) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from > to) return no(`"${token}" is a range that goes backwards: write it as ${to}-${from}`);
      for (let n = from; n <= to; n++) {
        const refused = add(n, token);
        if (refused !== undefined) return refused;
      }
    } else if (/^\d{1,3}$/.test(token)) {
      const refused = add(Number(token), token);
      if (refused !== undefined) return refused;
    } else {
      const found = plan.find((p) => p.id === token);
      if (found === undefined) return no(`"${token}" is neither an entry number nor an entry id of this set (ids: ${plan.map((p) => p.id).join(', ')})`);
      const refused = add(found.index, token);
      if (refused !== undefined) return refused;
    }
  }
  return { ok: true, indices: [...chosen].sort((a, b) => a - b) };
}

export type SetLifetime = { ok: true; input: LifetimeInput; source: 'hint' | 'chosen' } | { ok: false; message: string };

/**
 * The lifetime that is signed for one entry. A flag of the owner (`--times`, `--for`, `--until`) wins for every picked entry and is `chosen`; else the hint of
 * the caller is the default and is said (`hint`). No hint and no flag: NO lifetime is invented (never permanent by default), the owner is told the flags.
 */
export function setEntryLifetime(entry: Pick<SetEntryPlan, 'index' | 'id' | 'times' | 'for' | 'text'>, flags: LifetimeInput): SetLifetime {
  if (flags.times !== undefined || flags.for !== undefined || flags.until !== undefined) {
    return { ok: true, input: { ...(flags.times === undefined ? {} : { times: flags.times }), ...(flags.for === undefined ? {} : { for: flags.for }), ...(flags.until === undefined ? {} : { until: flags.until }) }, source: 'chosen' };
  }
  if (entry.times !== undefined) return { ok: true, input: { times: String(entry.times) }, source: 'hint' };
  if (entry.for !== undefined) return { ok: true, input: { for: entry.for }, source: 'hint' };
  return { ok: false, message: `entry ${entry.index} (${entry.id}: ${JSON.stringify(entry.text)}) carries no lifetime hint and you chose none: say how long it is allowed with --times <n>, --for <duration> or --until <date> (--for permanent says explicitly that it never expires). Nothing was signed` };
}

/** The stdin rule of an entry as the owner reads it. */
export const describeEntryInput = (input: InputDeclaration): string => describeInput(input);
