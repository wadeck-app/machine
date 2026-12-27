import { describe, expect, it } from 'vitest';
import { canonicalize, type Json } from './canonical.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import { authorize, policyBodyVersion, signPolicy, type DenyEntry, type PolicyBody, type PolicyEntry, type SignedPolicy } from './policy.js';
import { foldRestrictions } from './policyFold.js';
import { buildPolicyOp, signPolicyOp, type OpItem, type SignedPolicyOp } from './policyOp.js';
import { admitOp, applyPolicyToStore, emptyOpStore, retainedOps, type OpStore } from './policyOpStore.js';
import { buildReads } from './policyReads.js';

// Property tests of the fold and of admission (policy-deltas-candidate.md 2.2, 2.3). A small SEEDED generator (no dependency, no clock, no I/O): a failing seed
// is printed in the test name and reproduces. Small by design: 40 seeds, a handful of ops each.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const PEER_Q = '22222222-2222-4222-8222-222222222222';
const PEER_R = '55555555-5555-4555-8555-555555555555';
const admin = generateSigningKeyPair();
const KEY = keyId(admin.publicKey);
const ENV = { adminPublicKey: admin.publicKey, targetUuid: TARGET, now: NOW };
const SEEDS = Array.from({ length: 40 }, (_, i) => 1000 + i * 7919);

/** mulberry32: a 32 bit seeded generator. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rand = () => number;
const int = (r: Rand, n: number): number => Math.floor(r() * n);
const pick = <T>(r: Rand, xs: readonly T[]): T => xs[int(r, xs.length)] as T;
const subset = <T>(r: Rand, xs: readonly T[], p = 0.5): T[] => xs.filter(() => r() < p);
const shuffle = <T>(r: Rand, xs: readonly T[]): T[] => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = int(r, i + 1);
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
};

const COMMANDS = Array.from({ length: 8 }, (_, i) => `cmd-${i}`);
const ex = (command: string): PolicyEntry => ({ shell: 'sh', command });

interface Scenario {
  base: SignedPolicy;
  ops: SignedPolicyOp[];
}

let opCounter = 0;
function makeBase(r: Rand, withAliases: boolean): PolicyBody {
  const defaults = subset(r, COMMANDS, 0.6).map(ex);
  const peers: Record<string, PolicyEntry[]> = {};
  if (r() < 0.7) {
    peers[PEER_Q] = subset(r, COMMANDS, 0.5).map(ex);
  }
  if (r() < 0.3) {
    peers[PEER_R] = subset(r, COMMANDS, 0.5).map(ex);
  }
  if (withAliases && r() < 0.5) {
    defaults.push(ex('<@flow> run'));
  }
  const deny: DenyEntry[] = subset(r, ['blk-0', 'blk-1', 'blk-2'], 0.4).map((command) => ({ shell: 'sh', command }));
  const aliases = withAliases ? [{ name: 'flow', text: 'node f.js' }] : undefined;
  const b = { target: TARGET, version: 7, baseVersion: 6, adminKeyId: KEY, issuedAt: NOW, notBefore: NOW - 60, notAfter: NOW + 3600, defaults, peers, ...(deny.length > 0 ? { deny } : {}), ...(aliases === undefined ? {} : { aliases }) } as PolicyBody;
  return { ...b, v: policyBodyVersion([b.defaults, ...Object.values(b.peers)], b.deny, b.aliases) };
}

function makeItem(r: Rand, withAliases: boolean): OpItem {
  const kind = int(r, 5);
  if (kind <= 1) {
    return { list: 'defaults', shell: 'sh', text: pick(r, COMMANDS), action: 'remove', expanded: '', ...(r() < 0.5 ? { scope: pick(r, ['all', 'list'] as const) } : {}) };
  }
  if (kind === 2) {
    return { list: `peers.${pick(r, [PEER_Q, PEER_R])}`, shell: 'sh', text: pick(r, COMMANDS), action: 'remove', expanded: '' };
  }
  if (withAliases && kind === 3) {
    return { list: 'defaults', shell: 'sh', text: '<@flow> run', action: 'remove', expanded: 'node f.js run' };
  }
  return { list: 'deny', shell: 'sh', text: pick(r, [...COMMANDS, 'blk-0', 'blk-3']), action: 'put', expanded: '' };
}

function makeScenario(seed: number, withAliases: boolean): Scenario {
  const r = rng(seed);
  const base = signPolicy(makeBase(r, withAliases), admin.privateKeyPkcs8);
  const ops: SignedPolicyOp[] = [];
  const n = 2 + int(r, 5);
  for (let i = 0; i < n; i++) {
    const items = Array.from({ length: 1 + int(r, 3) }, () => makeItem(r, withAliases)).map((it) => (it.expanded === '' ? { ...it, expanded: it.text } : it));
    ops.push(signPolicyOp(buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items, id: `${String(++opCounter).padStart(22, '0')}` }), admin.privateKeyPkcs8));
  }
  return { base, ops };
}

const storeOf = (base: SignedPolicy): OpStore => ({ ...emptyOpStore(), base, version: base.body.version, highestSeen: base.body.version });
const admitAll = (store: OpStore, ops: readonly SignedPolicyOp[]): OpStore => ops.reduce((s, o) => admitOp(s, o, ENV).store, store);
const effectiveOf = (store: OpStore): string => {
  const f = foldRestrictions(store.base?.body ?? null, retainedOps(store), { target: TARGET, adminKeyId: KEY, now: NOW });
  if (!f.ok) {
    throw new Error(`fold failed: ${f.reason}: ${f.message}`);
  }
  return canonicalize(f.body as unknown as Json);
};
const ctxFold = { target: TARGET, adminKeyId: KEY, now: NOW };

describe('fold and admission: properties (seeded)', () => {
  it.each(SEEDS)('commutativity: any admission order gives the same retained set and the same effective lists (seed %i)', (seed) => {
    const { base, ops } = makeScenario(seed, true);
    const r = rng(seed ^ 0xabcdef);
    const reference = admitAll(storeOf(base), ops);
    expect(reference.ops).toHaveLength(ops.length);
    for (let k = 0; k < 3; k++) {
      const other = admitAll(storeOf(base), shuffle(r, ops));
      expect(other.ops.map((o) => o.body.id)).toEqual(reference.ops.map((o) => o.body.id));
      expect(effectiveOf(other)).toBe(effectiveOf(reference));
    }
  });

  it.each(SEEDS)('idempotence: a duplicate changes nothing, in the store and in the fold (seed %i)', (seed) => {
    const { base, ops } = makeScenario(seed, true);
    const once = admitAll(storeOf(base), ops);
    const twice = ops.reduce((s, o) => {
      const rr = admitOp(s, o, ENV);
      expect(rr.status).toBe('duplicate');
      return rr.store;
    }, once);
    expect(twice).toEqual(once);
    const folded = foldRestrictions(base.body, ops, ctxFold);
    const doubled = foldRestrictions(base.body, [...ops, ...ops], ctxFold);
    expect(doubled).toEqual(folded);
    // folding the folded body again with the same ops changes nothing (the restrictions are already in)
    if (folded.ok) {
      const again = foldRestrictions(folded.body, ops, ctxFold);
      expect(again.ok && canonicalize(again.body as unknown as Json)).toBe(canonicalize(folded.body as unknown as Json));
    }
  });

  it.each(SEEDS)('a restriction is never lifted by a policy that did not read it, and reading removes exactly the named ids (seed %i)', (seed) => {
    const { base, ops } = makeScenario(seed, false);
    const r = rng(seed ^ 0x5eed);
    const store = admitAll(storeOf(base), ops);
    const named = subset(r, ops, 0.5);
    const namedIds = new Set(named.map((o) => o.body.id));
    const built = buildReads({ retained: named });
    // a blind re-allow of everything, with both own lists, and no deny entry of its own
    const reallow: PolicyBody = { v: 1, target: TARGET, version: 8, baseVersion: 7, adminKeyId: KEY, issuedAt: NOW, notBefore: NOW - 60, notAfter: NOW + 3600, defaults: COMMANDS.map(ex), peers: { [PEER_Q]: COMMANDS.map(ex), [PEER_R]: COMMANDS.map(ex) } };
    const body: PolicyBody = built === undefined ? reallow : { ...reallow, v: 6, reads: built.reads };
    const result = applyPolicyToStore(store, signPolicy(body, admin.privateKeyPkcs8), ENV);
    if (!result.ok) {
      throw new Error(`${result.reason}: ${result.message}`);
    }

    // reading removes exactly the named ids, and they become covered with their digest
    expect(result.store.ops.map((o) => o.body.id).sort()).toEqual(ops.filter((o) => !namedIds.has(o.body.id)).map((o) => o.body.id).sort());
    expect(result.dropped.sort()).toEqual([...namedIds].sort());
    expect(result.store.covered.map((c) => c.id).sort()).toEqual([...namedIds].sort());

    // the oracle: what each op that was NOT read removes or blocks, computed independently with plain text equality (no aliases in this scenario)
    const lists: Record<string, Set<string>> = { defaults: new Set(COMMANDS), [PEER_Q]: new Set(COMMANDS), [PEER_R]: new Set(COMMANDS) };
    const blocked = new Set<string>();
    for (const o of ops.filter((x) => !namedIds.has(x.body.id))) {
      for (const it of o.body.items) {
        if (it.action === 'put') {
          blocked.add(it.text);
        } else if (it.list === 'defaults') {
          lists.defaults?.delete(it.text);
          if ((it.scope ?? 'all') === 'all') {
            lists[PEER_Q]?.delete(it.text);
            lists[PEER_R]?.delete(it.text);
          }
        } else {
          lists[it.list.slice('peers.'.length)]?.delete(it.text);
        }
      }
    }
    const eff = result.effective.body;
    expect(eff.defaults.map((e) => e.command).sort()).toEqual([...(lists.defaults as Set<string>)].sort());
    expect((eff.peers[PEER_Q] ?? []).map((e) => e.command).sort()).toEqual([...(lists[PEER_Q] as Set<string>)].sort());
    expect((eff.peers[PEER_R] ?? []).map((e) => e.command).sort()).toEqual([...(lists[PEER_R] as Set<string>)].sort());
    for (const text of blocked) expect(authorize(eff, PEER_Q, { shell: 'sh', command: text }, NOW, () => 0, 'admin', 'm', 'posix')).toMatchObject({ allowed: false, reason: 'deny-listed' });
    // and what it did read really is lifted: a named remove whose entry no unread op also removes is back
    for (const o of named) {
      for (const it of o.body.items) {
        if (it.action === 'remove' && it.list === 'defaults' && !blocked.has(it.text) && (lists.defaults as Set<string>).has(it.text)) {
          expect(eff.defaults.map((e) => e.command)).toContain(it.text);
        }
      }
    }
  });

  it.each(SEEDS)('a policy that reads every retained op leaves the base and nothing on top (seed %i)', (seed) => {
    const { base, ops } = makeScenario(seed, true);
    const store = admitAll(storeOf(base), ops);
    const built = buildReads({ retained: retainedOps(store) });
    const next: PolicyBody = { ...base.body, v: 6, version: 8, baseVersion: 7, reads: built!.reads };
    const result = applyPolicyToStore(store, signPolicy(next, admin.privateKeyPkcs8), ENV);
    if (!result.ok) {
      throw new Error(`${result.reason}: ${result.message}`);
    }
    expect(result.store.ops).toEqual([]);
    expect(result.heldBack).toEqual([]);
    // the effective lists are exactly the signed ones (the folded body only differs by the lowest version and the absence of reads)
    expect(result.effective.body.defaults).toEqual(next.defaults);
    expect(result.effective.body.peers).toEqual(next.peers);
    expect(result.effective.body.deny).toEqual(next.deny);
  });
});
