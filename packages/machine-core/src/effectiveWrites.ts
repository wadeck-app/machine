import type { FoldWrite } from './convergentFold.js';
import {
  MAX_DENY_ENTRIES,
  assertPolicyBody,
  entryExpansion,
  entryText,
  policyBodyVersion,
  type DenyEntry,
  type Limits,
  type PolicyBody,
  type PolicyEntry,
  type Shell,
} from './policy.js';
import { denyEntryOf, denyKey, foldRestrictions, sortedOps, type FoldContext, type OpEffect } from './policyFold.js';
import type { InputDeclaration } from './inputDeclaration.js';
import type { OpItem, PolicyOpBody } from './policyOp.js';
import { looksLikePlaceholder } from './template.js';

// THE definition of the effective list of a machine (MACH-239, convergent-policy-model.md 4 and 13). Three layers, applied in this order, and nothing else:
//
//   1. BASE: the last whole policy (the highest version). Older than every write.
//   2. RESTRICTIONS: the retained format 1 ops (policyFold.ts `foldRestrictions`): removes and blocks, applied on the base without any time check, as built.
//   3. WRITES: the winning write of every key from the convergent store (a put = allow or block, a remove = remove or unblock), applied on top, in key order.
//
// Time order between layers 2 and 3: a WIDENING write (an allow, or an unblock) loses to a retained restriction of the same key that is dated at or after it
// (`R.at >= W.at`: later wins, a tie goes to the restriction); it is then reported `shadowed-by-restriction` and not applied. A restriction EARLIER than the write
// does not stop it (re-add works). A restricting write (remove, block) needs no such check: it is applied after layer 2, so it can only add to it.
//
// Pure and total: no clock read, no I/O, the inputs are not changed. The result does not depend on the order of `writes` (sorted by key) nor of `retained`.
// Aliases: a write key is alias-free (the signer expanded it), so it is matched against the base by its text or by the expansion of the base entry; the alias table
// itself only changes through a whole policy. A put on `peers.<uuid>` applies only when that peer already has its own list (creating one would REPLACE the defaults
// for that peer): otherwise it is reported `no-own-list` and has no effect.

export type WriteState = 'in-force' | 'removed' | 'blocked' | 'unblocked' | 'shadowed-by-restriction' | 'no-own-list';
export interface WriteEffect {
  key: string;
  wid: string;
  state: WriteState;
}

export type ComposeResult =
  | { ok: true; body: PolicyBody; effects: WriteEffect[]; restrictionEffects: OpEffect[] }
  | { ok: false; reason: 'deny-list-full' | 'fold-invalid'; message: string };

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

interface ParsedKey {
  list: string;
  shell: Shell;
  text: string;
}
function parseKey(key: string): ParsedKey {
  const [list, shell, text] = key.split('\u0000');
  return { list: list as string, shell: shell as Shell, text: text as string };
}

const isWidening = (kind: FoldWrite['kind'], list: string): boolean => (kind === 'put' ? list !== 'deny' : list === 'deny');

/** A retained restriction op that is dated at or after the widening write and names the same command (same list, or a defaults remove that reaches the peer lists). */
function shadowedBy(w: FoldWrite, k: ParsedKey, restrictions: readonly { at: number; item: OpItem }[]): boolean {
  return restrictions.some(({ at, item }) => {
    if (at < w.at || item.shell !== k.shell || (item.expanded !== k.text && item.text !== k.text)) {
      return false;
    }
    if (item.list === k.list) {
      return true;
    }
    return item.action === 'remove' && item.list === 'defaults' && k.list.startsWith('peers.') && (item.scope ?? 'all') === 'all';
  });
}

export function composePolicy(base: PolicyBody | null, retained: readonly { body: PolicyOpBody }[], writes: readonly FoldWrite[], ctx: FoldContext): ComposeResult {
  const folded = foldRestrictions(base, retained, ctx);
  if (!folded.ok) {
    return { ok: false, reason: folded.reason, message: folded.message };
  }
  const aliases = folded.body.aliases ?? [];
  const defaults = clone(folded.body.defaults);
  const peers = clone(folded.body.peers);
  const deny: DenyEntry[] = clone(folded.body.deny ?? []);
  const effects: WriteEffect[] = [];

  const restrictions = sortedOps(retained).flatMap(({ body }) =>
    body.items.filter((i) => (i.action === 'remove' && i.list !== 'deny') || (i.action === 'put' && i.list === 'deny')).map((item) => ({ at: body.issuedAt, item })),
  );
  const equivalent = (e: PolicyEntry, shell: Shell, text: string): boolean => e.shell === shell && (entryText(e) === text || entryExpansion(e, aliases)?.text === text);
  const denyKeys = (): Set<string> => new Set(deny.map((d) => denyKey(d, aliases)));

  try {
    for (const w of [...writes].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
      const k = parseKey(w.key);
      const note = (state: WriteState): void => void effects.push({ key: w.key, wid: w.wid, state });
      if (isWidening(w.kind, k.list) && shadowedBy(w, k, restrictions)) {
        note('shadowed-by-restriction');
        continue;
      }
      if (k.list === 'deny') {
        const entry = denyEntryOf(k.shell, k.text);
        const key = denyKey(entry, aliases);
        if (w.kind === 'put') {
          if (!denyKeys().has(key)) {
            deny.push(entry);
          }
          note('blocked');
        } else {
          const kept = deny.filter((d) => denyKey(d, aliases) !== key);
          deny.splice(0, deny.length, ...kept);
          note('unblocked');
        }
        continue;
      }
      const holder = k.list === 'defaults' ? defaults : Object.hasOwn(peers, k.list.slice('peers.'.length)) ? (peers[k.list.slice('peers.'.length)] as PolicyEntry[]) : undefined;
      if (holder === undefined) {
        note('no-own-list');
        continue;
      }
      const kept = holder.filter((e) => !equivalent(e, k.shell, k.text));
      holder.splice(0, holder.length, ...kept);
      if (w.kind === 'remove') {
        note('removed');
        continue;
      }
      const limits = w.payload?.limits as Limits | undefined;
      const input = w.payload?.input as InputDeclaration | undefined;
      holder.push({ shell: k.shell, ...(looksLikePlaceholder(k.text) ? { template: k.text } : { command: k.text }), ...(limits === undefined ? {} : { limits }), ...(input === undefined ? {} : { input }) } as PolicyEntry);
      note('in-force');
    }
  } catch (e) {
    return { ok: false, reason: 'fold-invalid', message: `a write cannot be applied to the policy (${(e as Error).message}): sign the change again as a new op after reading the policy of this machine` };
  }

  if (deny.length > MAX_DENY_ENTRIES) {
    return {
      ok: false,
      reason: 'deny-list-full',
      message: `the folded deny list would hold ${deny.length} entries, the limit is ${MAX_DENY_ENTRIES}: remove blocks that are not needed (machine admin block <machine> --remove), or cover several commands with one typed block`,
    };
  }
  const body: PolicyBody = { ...folded.body, v: policyBodyVersion([defaults, ...Object.values(peers)], deny, folded.body.aliases, { maxEntriesPerList: folded.body.maxEntriesPerList }), defaults, peers };
  if (deny.length > 0) {
    body.deny = deny;
  } else {
    delete body.deny;
  }
  try {
    assertPolicyBody(body);
  } catch (e) {
    return { ok: false, reason: 'fold-invalid', message: `the policy with the writes on top is not valid (${(e as Error).message}): sign a whole policy that replaces the entries concerned` };
  }
  return { ok: true, body, effects, restrictionEffects: folded.effects };
}

