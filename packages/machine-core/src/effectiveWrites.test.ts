import { describe, expect, it } from 'vitest';
import type { FoldWrite } from './convergentFold.js';
import { composePolicy } from './effectiveWrites.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import { authorize, type PolicyBody, type PolicyEntry } from './policy.js';
import { buildPolicyOp, opItemKey, policyOpWrites, type OpItem, type PolicyOpBody } from './policyOp.js';
import { MAX_DENY_ENTRIES } from './policy.js';

// MACH-239 step 2: the ONE definition of the effective list (effectiveWrites.ts): base whole policy, then the retained restriction ops (format 1), then the winning
// convergent writes. A restriction later than (or tied with) a widening write shadows it; every write beats the base.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const KEY = keyId(generateSigningKeyPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY, now: NOW };

const base = (defaults: PolicyEntry[] = [], over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 1,
  target: TARGET,
  version: 3,
  baseVersion: 2,
  adminKeyId: KEY,
  issuedAt: NOW - 100,
  notBefore: NOW - 100,
  notAfter: NOW + 100,
  defaults,
  peers: {},
  ...over,
});
const item = (list: string, text: string, action: 'put' | 'remove', over: Partial<OpItem> = {}): OpItem => ({ list, shell: 'sh', text, action, expanded: text, ...over });
const op = (items: OpItem[], at: number, id: string): PolicyOpBody => ({ ...buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: at, items, id }), v: items.some((i) => (i.action === 'put' && i.list !== 'deny') || (i.action === 'remove' && i.list === 'deny')) ? 2 : 1 });
const id = (n: number): string => `op${String(n).padStart(20, '0')}`;
const writesOf = (items: OpItem[], at: number, n: number): FoldWrite[] => policyOpWrites(op(items, at, id(n)));
const entry = (command: string, over: Partial<PolicyEntry> = {}): PolicyEntry => ({ shell: 'sh', command, ...over }) as PolicyEntry;
const ok = (r: ReturnType<typeof composePolicy>): PolicyBody => {
  if (!r.ok) {
    throw new Error(`expected ok, got ${r.reason}: ${r.message}`);
  }
  return r.body;
};
const commands = (list: PolicyEntry[]): string[] => list.map((e) => e.command ?? e.template ?? '');

describe('composePolicy: layers', () => {
  it('no write and no restriction: the base itself', () => {
    const b = base([entry('ls')]);
    expect(ok(composePolicy(b, [], [], ctx))).toEqual(b);
  });

  it('a put adds the entry with its limits and input, and the command is authorized', () => {
    const w = writesOf([item('defaults', 'uptime', 'put', { limits: { maxCalls: 2 } })], NOW, 1);
    const body = ok(composePolicy(base(), [], w, ctx));
    expect(body.defaults).toEqual([{ shell: 'sh', command: 'uptime', limits: { maxCalls: 2 } }]);
    expect(authorize(body, PEER, { shell: 'sh', command: 'uptime' }, NOW, () => 0, 'admin', undefined, 'posix')).toMatchObject({ allowed: true });
  });

  it('a put with a placeholder becomes a typed entry', () => {
    const body = ok(composePolicy(base(), [], writesOf([item('defaults', 'ping <host:name>', 'put')], NOW, 1), ctx));
    expect(body.defaults).toEqual([{ shell: 'sh', template: 'ping <host:name>' }]);
  });

  it('a put replaces the entry of the same key (new limits), it never duplicates it', () => {
    const body = ok(composePolicy(base([entry('uptime'), entry('ls')]), [], writesOf([item('defaults', 'uptime', 'put', { limits: { maxCalls: 1 } })], NOW, 1), ctx));
    expect(body.defaults).toEqual([{ shell: 'sh', command: 'ls' }, { shell: 'sh', command: 'uptime', limits: { maxCalls: 1 } }]);
  });

  it('a remove write beats the base entry of that key, in the named list only', () => {
    const own = base([entry('uptime')], { peers: { [PEER]: [entry('uptime')] } });
    const body = ok(composePolicy(own, [], writesOf([item('defaults', 'uptime', 'remove'), item('defaults', 'x', 'put')], NOW, 1), ctx));
    expect(commands(body.defaults)).toEqual(['x']);
    expect(commands(body.peers[PEER] as PolicyEntry[])).toEqual(['uptime']);
  });

  it('a put on a peer list that does not exist has no effect (it would replace the defaults for that peer); with the list it applies', () => {
    const w = writesOf([item(`peers.${PEER}`, 'uptime', 'put')], NOW, 1);
    const none = composePolicy(base([entry('ls')]), [], w, ctx);
    expect(ok(none).peers).toEqual({});
    if (none.ok) {
      expect(none.effects).toContainEqual(expect.objectContaining({ state: 'no-own-list' }));
    }
    expect(commands(ok(composePolicy(base([entry('ls')], { peers: { [PEER]: [entry('a')] } }), [], w, ctx)).peers[PEER] as PolicyEntry[])).toEqual(['a', 'uptime']);
  });

  it('with no base at all the writes stand on an empty skeleton for this machine', () => {
    const body = ok(composePolicy(null, [], writesOf([item('defaults', 'uptime', 'put')], NOW, 1), ctx));
    expect(body).toMatchObject({ target: TARGET, version: 1, baseVersion: 0, peers: {} });
    expect(commands(body.defaults)).toEqual(['uptime']);
  });

  it('an expired put stays listed (authorize refuses it as expired and offers the renewal), it does not vanish', () => {
    const body = ok(composePolicy(base(), [], writesOf([item('defaults', 'uptime', 'put', { limits: { expiresAt: NOW - 1 } })], NOW - 50, 1), ctx));
    expect(body.defaults).toHaveLength(1);
  });
});

describe('composePolicy: time order between a write and a retained restriction op', () => {
  const restriction = (items: OpItem[], at: number, n: number): { body: PolicyOpBody } => ({ body: op(items, at, id(n)) });

  it('a restriction LATER than a put shadows it (the entry is gone), whatever the base says', () => {
    const w = writesOf([item('defaults', 'uptime', 'put')], NOW, 1);
    const r = composePolicy(base(), [restriction([item('defaults', 'uptime', 'remove')], NOW + 5, 2)], w, ctx);
    expect(ok(r).defaults).toEqual([]);
    if (r.ok) {
      expect(r.effects).toContainEqual(expect.objectContaining({ state: 'shadowed-by-restriction' }));
    }
  });

  it('a restriction EARLIER than the put does not: the put re-adds the command (re-add works)', () => {
    const w = writesOf([item('defaults', 'uptime', 'put')], NOW, 1);
    expect(commands(ok(composePolicy(base([entry('uptime')]), [restriction([item('defaults', 'uptime', 'remove')], NOW - 5, 2)], w, ctx)).defaults)).toEqual(['uptime']);
  });

  it('ties go to the restriction', () => {
    const w = writesOf([item('defaults', 'uptime', 'put')], NOW, 1);
    expect(ok(composePolicy(base(), [restriction([item('defaults', 'uptime', 'remove')], NOW, 2)], w, ctx)).defaults).toEqual([]);
  });

  it('a defaults remove with scope all (the default) also shadows a put on a peer list; scope list does not', () => {
    const w = writesOf([item(`peers.${PEER}`, 'uptime', 'put')], NOW, 1);
    const own = base([], { peers: { [PEER]: [] } });
    expect(ok(composePolicy(own, [restriction([item('defaults', 'uptime', 'remove')], NOW + 1, 2)], w, ctx)).peers[PEER]).toEqual([]);
    expect(commands(ok(composePolicy(own, [restriction([item('defaults', 'uptime', 'remove', { scope: 'list' })], NOW + 1, 2)], w, ctx)).peers[PEER] as PolicyEntry[])).toEqual(['uptime']);
  });

  it('a block later than an unblock keeps the command blocked; an earlier one is lifted by it', () => {
    const blocked = base([], { v: 4, deny: [{ shell: 'sh', command: 'reboot' }] });
    const unblock = writesOf([item('deny', 'reboot', 'remove'), item('defaults', 'x', 'put')], NOW, 1);
    expect(ok(composePolicy(blocked, [], unblock, ctx)).deny ?? []).toEqual([]);
    expect(ok(composePolicy(base(), [restriction([item('deny', 'reboot', 'put')], NOW + 1, 2)], unblock, ctx)).deny).toEqual([{ shell: 'sh', command: 'reboot' }]);
    expect(ok(composePolicy(base(), [restriction([item('deny', 'reboot', 'put')], NOW - 1, 2)], unblock, ctx)).deny ?? []).toEqual([]);
  });

  it('a block write adds the block, and a deny always beats an allow of the same command', () => {
    const w = writesOf([item('deny', 'reboot', 'put'), item('defaults', 'reboot', 'put')], NOW, 1);
    const body = ok(composePolicy(base(), [], w, ctx));
    expect(body.deny).toEqual([{ shell: 'sh', command: 'reboot' }]);
    expect(authorize(body, PEER, { shell: 'sh', command: 'reboot' }, NOW, () => 0, 'admin', undefined, 'posix')).toMatchObject({ allowed: false, reason: 'deny-listed' });
  });
});

describe('composePolicy: convergence and limits', () => {
  it('the result does not depend on the order of the writes', () => {
    const ws = [...writesOf([item('defaults', 'b', 'put'), item('defaults', 'a', 'put'), item('defaults', 'c', 'remove')], NOW, 1), ...writesOf([item('defaults', 'd', 'put')], NOW + 1, 2)];
    const forward = JSON.stringify(ok(composePolicy(base([entry('c')]), [], ws, ctx)));
    expect(JSON.stringify(ok(composePolicy(base([entry('c')]), [], [...ws].reverse(), ctx)))).toBe(forward);
  });

  it('the base layer is below every write: a newer whole policy that lists a removed key does not bring it back', () => {
    const w = writesOf([item('defaults', 'uptime', 'remove'), item('defaults', 'x', 'put')], NOW, 1);
    const v3 = ok(composePolicy(base([entry('uptime')]), [], w, ctx));
    const v4 = ok(composePolicy(base([entry('uptime')], { version: 4, baseVersion: 3 }), [], w, ctx));
    expect(commands(v3.defaults)).toEqual(commands(v4.defaults));
    expect(commands(v4.defaults)).not.toContain('uptime');
  });

  it('a folded deny list over the cap is a typed failure (deny-list-full), never a truncation', () => {
    const items = Array.from({ length: MAX_DENY_ENTRIES + 1 }, (_, i) => item('deny', `cmd${i}`, 'put'));
    const ws = [...Array(2)].flatMap((_, k) => writesOf(items.slice(k * 26, k * 26 + 26), NOW, k + 1));
    const r = composePolicy(base(), [], ws, ctx);
    expect(r).toMatchObject({ ok: false, reason: 'deny-list-full' });
  });

  it('an item the base alias table would expand differently is matched by its stored text (writes are alias-free)', () => {
    const w = writesOf([item('defaults', 'uptime', 'put')], NOW, 1);
    expect(opItemKey({ list: 'defaults', shell: 'sh', expanded: 'uptime' })).toBe(w[0]?.key);
  });
});
