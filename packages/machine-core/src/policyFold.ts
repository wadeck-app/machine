import { canonicalEntry, parseTemplate, placeholderShape } from './template.js';
import { expandAliases, hasAliasMarker, type CommandAlias } from './commandAlias.js';
import {
  MAX_DENY_ENTRIES,
  assertPolicyBody,
  entryExpansion,
  entryMatches,
  entryText,
  policyBodyVersion,
  type DenyEntry,
  type PolicyBody,
  type PolicyEntry,
  type Shell,
} from './policy.js';
import type { OpItem, PolicyOpBody } from './policyOp.js';
import type { Platform } from './typedParams.js';

// The FOLD (policy-deltas-candidate.md 2.2, 2.4): the effective lists = the base layer (the last whole policy) with the retained restriction ops applied.
// Pure and total: no clock, no I/O. Restrictions commute and are idempotent, so the result depends on the SET of ops, never on the order they arrived in
// (ops are sorted by id here, and a duplicate id is one op).
//
// The folded body is ALIAS-FREE for what ops add: a retained block enters as its reviewed `expanded` text (and, when its alias drifted, ALSO as the current
// expansion), so a changed or removed alias never lifts a block and the fold never needs an alias an op names. It is built at the LOWEST body version that
// holds its content and passed through `assertPolicyBody` (fold-and-assert): an unloadable state is reported here, never written.

export interface FoldContext {
  /** Used only to build the empty skeleton when there is no base (2.10). */
  target: string;
  adminKeyId: string;
  now: number;
  /** Platform of the machine, for the "still allowed by" report (default `windows`, the strict answer). */
  platform?: Platform;
}

/** What one item of one op did to the base layer (status text of the page and of `machine requests`). */
export interface OpEffect {
  opId: string;
  index: number;
  action: 'remove' | 'put';
  list: string;
  /** `put`: deny entries this item added to the folded list (0: the base already blocked it). */
  added: number;
  /** Entries removed across the lists the item reached (0: nothing to remove in the base, the op is kept). */
  removed: number;
  /** `remove` on defaults, scope all: the own lists (peer uuids) that held an equivalent entry and lost it. */
  ownLists: string[];
  /** `remove` on a peer list that does not exist: the defaults still allow it for that peer ("no effect now"). */
  noOwnList?: true;
  /** `remove` only: texts of the entries that still allow the removed command line (a non-equivalent typed entry): never reported as "removed". */
  stillAllowedBy?: string[];
}

export type FoldResult =
  | { ok: true; body: PolicyBody; effects: OpEffect[]; denyCount: number }
  | { ok: false; reason: 'deny-list-full' | 'fold-invalid'; message: string; denyCount?: number; blocks?: string[] };

const NO_ALIASES: readonly CommandAlias[] = [];

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Op ids are unique in a store; a duplicate id (same document twice) is ONE op, so a duplicate never changes the fold. Sorted by id: the order of arrival is erased. */
export function sortedOps<T extends { body: PolicyOpBody }>(ops: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const o of ops) if (!byId.has(o.body.id)) {
    byId.set(o.body.id, o);
  }
  return [...byId.values()].sort((a, b) => (a.body.id < b.body.id ? -1 : a.body.id > b.body.id ? 1 : 0));
}

/** The canonical form that decides what a duplicate deny entry is: the one the policy reader uses (expansion first, then the typed or exact canonical form). */
export function denyKey(entry: DenyEntry, aliases: readonly CommandAlias[]): string {
  const line = entryExpansion(entry, aliases)?.text ?? (entry.template !== undefined ? entry.template : (entry.command as string));
  return entry.template !== undefined ? canonicalEntry(entry.shell, { kind: 'typed', template: parseTemplate(line, entry.shell) }) : canonicalEntry(entry.shell, { kind: 'exact', command: line });
}

export const denyEntryOf = (shell: Shell, line: string): DenyEntry => (placeholderShape(line) !== undefined ? { shell, template: line } : { shell, command: line });

/** The remove item reaches the entry: same shell, and the same text as signed OR the same expansion (current aliases) as the reviewed `expanded`. */
const equivalent = (entry: PolicyEntry, item: OpItem, aliases: readonly CommandAlias[]): boolean =>
  entry.shell === item.shell && (entryText(entry) === item.text || entryExpansion(entry, aliases)?.text === item.expanded);

export function foldRestrictions(base: PolicyBody | null, ops: readonly { body: PolicyOpBody }[], ctx: FoldContext): FoldResult {
  const aliases: readonly CommandAlias[] = base?.aliases ?? NO_ALIASES;
  const defaults: PolicyEntry[] = base === null ? [] : clone(base.defaults);
  const peers: Record<string, PolicyEntry[]> = base === null ? {} : clone(base.peers);
  const deny: DenyEntry[] = base?.deny === undefined ? [] : clone(base.deny);
  const effects: OpEffect[] = [];
  const reached: Array<{ effect: OpEffect; item: OpItem; lists: PolicyEntry[][] }> = [];
  const denyKeys = new Set<string>();
  const added: Array<{ opId: string; label: string }> = [];

  try {
    for (const entry of deny) denyKeys.add(denyKey(entry, aliases));
  } catch (e) {
    return { ok: false, reason: 'fold-invalid', message: `the deny list of the base policy cannot be read (${(e as Error).message}): reinstall the current policy` };
  }

  for (const { body: op } of sortedOps(ops)) {
    for (let index = 0; index < op.items.length; index++) {
      const item = op.items[index] as OpItem;
      const effect: OpEffect = { opId: op.id, index, action: item.action, list: item.list, added: 0, removed: 0, ownLists: [] };
      effects.push(effect);
      if (item.action === 'remove') {
        const names: string[] = [];
        if (item.list === 'defaults') {
          names.push('defaults');
          if ((item.scope ?? 'all') === 'all') {
            names.push(...Object.keys(peers).sort());
          }
        } else {
          const peer = item.list.slice('peers.'.length);
          if (Object.hasOwn(peers, peer)) {
            names.push(peer);
          } else {
            effect.noOwnList = true;
          }
        }
        const lists: PolicyEntry[][] = [];
        for (const name of names) {
          const holder = name === 'defaults' ? defaults : (peers[name] as PolicyEntry[]);
          const kept = holder.filter((e) => !equivalent(e, item, aliases));
          const removed = holder.length - kept.length;
          if (removed > 0) {
            effect.removed += removed;
            if (name !== 'defaults' && item.list === 'defaults') {
              effect.ownLists.push(name);
            }
          }
          if (name === 'defaults') {
            defaults.splice(0, defaults.length, ...kept);
          } else {
            peers[name] = kept;
          }
        }
        reached.push({ effect, item, lists });
        for (const name of names) lists.push(name === 'defaults' ? defaults : (peers[name] as PolicyEntry[]));
      } else {
        const lines = [item.expanded];
        if (hasAliasMarker(item.text)) {
          const current = expandAliases(item.text, aliases);
          if (current.ok && current.text !== item.expanded) {
            lines.push(current.text);
          }
        }
        for (const line of lines) {
          const entry = denyEntryOf(item.shell, line);
          try {
            const key = denyKey(entry, aliases);
            if (denyKeys.has(key)) {
              continue;
            }
            denyKeys.add(key);
          } catch (e) {
            return { ok: false, reason: 'fold-invalid', message: `op ${op.id} items[${index}] cannot be folded into a block: ${(e as Error).message}: fix the text and sign the restriction again (a new op)` };
          }
          deny.push(entry);
          effect.added += 1;
          added.push({ opId: op.id, label: `${op.id} (${item.shell} "${line}")` });
        }
      }
    }
  }

  // What still allows a removed line (after ALL removals): a non-equivalent typed entry is reported, never hidden behind "removed".
  for (const { effect, item, lists } of reached) {
    const still: string[] = [];
    for (const list of lists) {
      for (const e of list) if (entryMatches(e, { shell: item.shell, command: item.expanded }, ctx.platform ?? 'windows', aliases)) {
        still.push(entryText(e));
      }
    }
    if (still.length > 0) {
      effect.stillAllowedBy = [...new Set(still)];
    }
  }

  if (deny.length > MAX_DENY_ENTRIES) {
    return {
      ok: false,
      reason: 'deny-list-full',
      denyCount: deny.length,
      blocks: added.map((a) => a.label),
      message: `the folded deny list would hold ${deny.length} entries, the limit is ${MAX_DENY_ENTRIES}; blocks not yet read by a whole policy: ${added.map((a) => a.label).join(', ')}: read the policy of the target (machine admin policy refresh <machine>), remove blocks or cover several commands with one typed entry, and keep within ${MAX_DENY_ENTRIES}`,
    };
  }

  const withAliases = base?.aliases !== undefined && base.aliases.length > 0 ? { aliases: clone(base.aliases) } : {};
  const body: PolicyBody = {
    v: policyBodyVersion([defaults, ...Object.values(peers)], deny, base?.aliases, { maxEntriesPerList: base?.maxEntriesPerList }),
    target: base?.target ?? ctx.target,
    version: base?.version ?? 1,
    baseVersion: base?.baseVersion ?? 0,
    adminKeyId: base?.adminKeyId ?? ctx.adminKeyId,
    issuedAt: base?.issuedAt ?? ctx.now,
    notBefore: base?.notBefore ?? ctx.now,
    notAfter: base?.notAfter ?? ctx.now + 3600,
    defaults,
    peers,
    ...(deny.length > 0 ? { deny } : {}),
    ...withAliases,
    ...(base?.maxEntriesPerList === undefined ? {} : { maxEntriesPerList: base.maxEntriesPerList }),
  };
  try {
    assertPolicyBody(body);
  } catch (e) {
    return { ok: false, reason: 'fold-invalid', message: `the folded policy is not valid (${(e as Error).message}): the restrictions and the base policy cannot be combined; read the policy of the target and sign a whole policy that reads them` };
  }
  return { ok: true, body, effects, denyCount: deny.length };
}
