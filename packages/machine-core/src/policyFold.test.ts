import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { MAX_DENY_ENTRIES, assertPolicyBody, authorize, policyBodyVersion, type DenyEntry, type PolicyBody, type PolicyEntry } from './policy.js';
import { foldRestrictions, type FoldContext } from './policyFold.js';
import { buildPolicyOp, type OpItem, type PolicyOpBody } from './policyOp.js';

// The FOLD (policy-deltas-candidate.md 2.2 and 2.4): base layer + retained restriction ops = the effective lists. Pure, no clock.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const PEER_Q = '22222222-2222-4222-8222-222222222222';
const PEER_R = '55555555-5555-4555-8555-555555555555';
const KEY = keyId(generateSigningKeyPair().publicKey);
const ctx: FoldContext = { target: TARGET, adminKeyId: KEY, now: NOW };

const ex = (shell: PolicyEntry['shell'], command: string, limits?: PolicyEntry['limits']): PolicyEntry => ({ shell, command, ...(limits ? { limits } : {}) });
const ty = (shell: PolicyEntry['shell'], template: string): PolicyEntry => ({ shell, template });
const blockEx = (shell: DenyEntry['shell'], command: string): DenyEntry => ({ shell, command });

const base = (over: Partial<PolicyBody> & { defaults?: PolicyEntry[] } = {}): PolicyBody => {
  const b = { target: TARGET, version: 7, baseVersion: 6, adminKeyId: KEY, issuedAt: NOW, notBefore: NOW - 60, notAfter: NOW + 3600, defaults: [], peers: {}, ...over } as PolicyBody;
  return { ...b, v: policyBodyVersion([b.defaults, ...Object.values(b.peers)], b.deny, b.aliases) };
};
let counter = 0;
const opId = (): string => `${String(++counter).padStart(22, '0')}`;
const item = (action: 'remove' | 'put', list: string, text: string, over: Partial<OpItem> = {}): OpItem => ({ list, shell: 'sh', text, action, expanded: text, ...over });
const op = (items: OpItem[], id = opId()): { body: PolicyOpBody } => ({ body: { ...buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items, id }) } });
const rm = (text: string, over: Partial<OpItem> = {}) => item('remove', 'defaults', text, over);
const block = (text: string, over: Partial<OpItem> = {}) => item('put', 'deny', text, over);

const fold = (b: PolicyBody | null, ops: { body: PolicyOpBody }[]) => {
  const r = foldRestrictions(b, ops, ctx);
  if (!r.ok) {
    throw new Error(`fold failed: ${r.reason}: ${r.message}`);
  }
  return r;
};
const texts = (list: PolicyEntry[]) => list.map((e) => e.command ?? e.template);

describe('fold: no op', () => {
  it('returns the content of the base at its lowest version, without reads or resets', () => {
    const withReads = { ...base({ defaults: [ex('sh', 'uptime')] }), v: 6 as const, reads: { ids: ['0'.repeat(22)], digest: 'a'.repeat(64) } };
    const r = fold(withReads, []);
    expect(r.body.v).toBe(1);
    expect(r.body.reads).toBeUndefined();
    expect(texts(r.body.defaults)).toEqual(['uptime']);
    expect(r.body.version).toBe(7);
  });

  it('with no base and no op: an empty policy that passes assertPolicyBody (nothing is allowed)', () => {
    const r = fold(null, []);
    expect(r.body.defaults).toEqual([]);
    expect(() => assertPolicyBody(r.body)).not.toThrow();
  });
});

describe('fold: remove', () => {
  it('removes the entry of the same shell and text, keeps the others, and counts what it removed', () => {
    const o = op([rm('uptime')]);
    const r = fold(base({ defaults: [ex('sh', 'uptime'), ex('sh', 'df'), ex('bash', 'uptime')] }), [o]);
    expect(r.body.defaults.map((e) => `${e.shell}:${e.command}`)).toEqual(['sh:df', 'bash:uptime']);
    expect(r.effects[0]).toMatchObject({ opId: o.body.id, index: 0, removed: 1 });
  });

  it('removes a typed entry by its template text and any limits it carried', () => {
    const r = fold(base({ defaults: [ty('sh', 'kill <pid:int(1,99999)>'), ex('sh', 'uptime', { maxCalls: 3 })] }), [op([rm('kill <pid:int(1,99999)>'), rm('uptime')])]);
    expect(r.body.defaults).toEqual([]);
  });

  it('equivalence by expansion: an alias-form entry is removed by the plain line, and a plain entry by the alias-form text', () => {
    const aliases = [{ name: 'flow', text: 'node /opt/flow.js' }];
    const b = base({ defaults: [ex('sh', '<@flow> run'), ex('sh', 'node /opt/flow.js stop'), ex('sh', 'uptime')], aliases });
    const r1 = fold(b, [op([rm('node /opt/flow.js run')])]);
    expect(texts(r1.body.defaults)).toEqual(['node /opt/flow.js stop', 'uptime']);
    const r2 = fold(b, [op([rm('<@flow> stop', { expanded: 'node /opt/flow.js stop' })])]);
    expect(texts(r2.body.defaults)).toEqual(['<@flow> run', 'uptime']);
  });

  it('equivalence by the SIGNED expansion: an alias that changed since signing does not hide an entry written in text form', () => {
    const b = base({ defaults: [ex('sh', 'old-tool run')], aliases: [{ name: 'tool', text: 'new-tool' }] });
    const r = fold(b, [op([rm('<@tool> run', { expanded: 'old-tool run' })])]);
    expect(r.body.defaults).toEqual([]);
  });

  it('a remove of a key the base does not hold is kept without effect (a later blind policy could add it)', () => {
    const o = op([rm('reboot')]);
    const r = fold(base({ defaults: [ex('sh', 'uptime')] }), [o]);
    expect(texts(r.body.defaults)).toEqual(['uptime']);
    expect(r.effects[0]).toMatchObject({ removed: 0 });
  });

  it('reports a command that stays allowed by a non-equivalent typed entry (never "removed")', () => {
    const b = base({ defaults: [ex('sh', 'kill 42'), ty('sh', 'kill <pid:int(1,99999)>')] });
    const r = fold(b, [op([rm('kill 42')])]);
    expect(texts(r.body.defaults)).toEqual(['kill <pid:int(1,99999)>']);
    expect(r.effects[0]?.stillAllowedBy).toEqual(['kill <pid:int(1,99999)>']);
  });
});

describe('fold: own lists (2.2.3 and 2.2.4)', () => {
  const b = () => base({ defaults: [ex('sh', 'uptime'), ex('sh', 'df')], peers: { [PEER_Q]: [ex('sh', 'uptime'), ex('sh', 'who')], [PEER_R]: [ex('sh', 'who')] } });

  it('a remove on defaults reaches the defaults AND every own list holding an equivalent entry (scope all is the default)', () => {
    const o = op([rm('uptime')]);
    const r = fold(b(), [o]);
    expect(texts(r.body.defaults)).toEqual(['df']);
    expect(texts(r.body.peers[PEER_Q] as PolicyEntry[])).toEqual(['who']);
    expect(texts(r.body.peers[PEER_R] as PolicyEntry[])).toEqual(['who']);
    expect(r.effects[0]).toMatchObject({ removed: 2, ownLists: [PEER_Q] });
  });

  it('scope list leaves the own lists alone', () => {
    const r = fold(b(), [op([rm('uptime', { scope: 'list' })])]);
    expect(texts(r.body.defaults)).toEqual(['df']);
    expect(texts(r.body.peers[PEER_Q] as PolicyEntry[])).toEqual(['uptime', 'who']);
  });

  it('a remove on a peer list applies to that own list only', () => {
    const r = fold(b(), [op([item('remove', `peers.${PEER_Q}`, 'uptime')])]);
    expect(texts(r.body.defaults)).toEqual(['uptime', 'df']);
    expect(texts(r.body.peers[PEER_Q] as PolicyEntry[])).toEqual(['who']);
  });

  it('a remove on a peer that has no own list is admitted with "no effect now": the defaults still allow it', () => {
    const r = fold(b(), [op([item('remove', `peers.${'66666666-6666-4666-8666-666666666666'}`, 'uptime')])]);
    expect(texts(r.body.defaults)).toEqual(['uptime', 'df']);
    expect(r.effects[0]).toMatchObject({ removed: 0, noOwnList: true });
  });

  it('an own list emptied by a remove stays an own list (the peer then has nothing, it does not fall back to the defaults)', () => {
    const r = fold(b(), [op([item('remove', `peers.${PEER_R}`, 'who')])]);
    expect(r.body.peers[PEER_R]).toEqual([]);
  });
});

describe('fold: block (put on deny) is alias-free (2.4)', () => {
  it('adds the reviewed expanded text, at the lowest body version that holds it (4, or 5 when the base has aliases)', () => {
    const r = fold(base({ defaults: [ex('sh', 'uptime')] }), [op([block('rm -rf /x')])]);
    expect(r.body.v).toBe(4);
    expect(r.body.deny).toEqual([blockEx('sh', 'rm -rf /x')]);
    const withAlias = fold(base({ defaults: [], aliases: [{ name: 'flow', text: 'node f.js' }] }), [op([block('rm -rf /x')])]);
    expect(withAlias.body.v).toBe(5);
  });

  it('keeps the base deny entries first and adds the op blocks in op id order, whatever the arrival order', () => {
    const b = base({ deny: [blockEx('sh', 'reboot')] });
    const o1 = op([block('b-cmd')], '1'.repeat(22));
    const o2 = op([block('a-cmd')], '2'.repeat(22));
    const r12 = fold(b, [o1, o2]);
    const r21 = fold(b, [o2, o1]);
    expect(r12.body.deny?.map((d) => d.command)).toEqual(['reboot', 'b-cmd', 'a-cmd']);
    expect(r21.body.deny).toEqual(r12.body.deny);
  });

  it('a block whose alias drifted holds both expansions: the reviewed one and the current one', () => {
    const b = base({ aliases: [{ name: 'flow', text: 'node /opt/flow2.js' }] });
    const r = fold(b, [op([block('<@flow> worker', { expanded: 'node /opt/flow.js worker' })])]);
    expect(r.body.deny?.map((d) => d.command)).toEqual(['node /opt/flow.js worker', 'node /opt/flow2.js worker']);
    expect(r.denyCount).toBe(2);
  });

  it('a block whose alias no longer exists keeps the reviewed expansion (a removed alias never lifts a block)', () => {
    const r = fold(base({ defaults: [] }), [op([block('<@flow> worker', { expanded: 'node /opt/flow.js worker' })])]);
    const folded = r.body;
    expect(folded.deny?.map((d) => d.command)).toEqual(['node /opt/flow.js worker']);
    expect(authorize(folded, PEER_Q, { shell: 'sh', command: 'node /opt/flow.js worker' }, NOW, () => 0, 'admin', 'm', 'posix')).toMatchObject({ allowed: false, reason: 'deny-listed' });
  });

  it('does not count twice a block the base already holds (dedup on the expansion, as the policy reader does)', () => {
    const b = base({ deny: [blockEx('sh', '<@flow> worker')], aliases: [{ name: 'flow', text: 'node f.js' }] });
    const r = fold(b, [op([block('node f.js worker')]), op([block('<@flow> worker', { expanded: 'node f.js worker' })])]);
    expect(r.denyCount).toBe(1);
  });

  it('a typed block is folded as a typed deny entry', () => {
    const r = fold(base({}), [op([block('kill <pid:int(1,99999)>')])]);
    expect(r.body.deny).toEqual([{ shell: 'sh', template: 'kill <pid:int(1,99999)>' }]);
  });

  it('wins over an allow: the folded body refuses the command', () => {
    const r = fold(base({ defaults: [ex('sh', 'uptime')] }), [op([block('uptime')])]);
    expect(authorize(r.body, PEER_Q, { shell: 'sh', command: 'uptime' }, NOW, () => 0, 'admin', 'm', 'posix')).toMatchObject({ allowed: false, reason: 'deny-listed' });
  });
});

describe('fold: cap and assertion (fold-and-assert)', () => {
  const fifty = (n: number): DenyEntry[] => Array.from({ length: n }, (_, i) => blockEx('sh', `cmd-${i}`));

  it('exactly 50 folded entries is accepted', () => {
    const r = fold(base({ deny: fifty(48) }), [op([block('x1'), block('x2')])]);
    expect(r.denyCount).toBe(MAX_DENY_ENTRIES);
  });

  it('51 folded entries is deny-list-full naming the blocks that cross it and the fix', () => {
    const o = op([block('x1'), block('x2')]);
    const r = foldRestrictions(base({ deny: fifty(50) }), [o], ctx);
    expect(r).toMatchObject({ ok: false, reason: 'deny-list-full', denyCount: 52 });
    expect(r.ok ? '' : r.message).toMatch(/x1.*x2|x2.*x1/);
    expect(r.ok ? '' : r.message).toMatch(/policy refresh/);
  });

  it('a block that cannot be parsed is fold-invalid with the item named (a typed text with an unknown type)', () => {
    const o = op([block('kill <pid:nonsense>')]);
    const r = foldRestrictions(base({}), [o], ctx);
    expect(r).toMatchObject({ ok: false, reason: 'fold-invalid' });
    expect(r.ok ? '' : r.message).toContain(o.body.id);
  });

  it('the folded body always passes assertPolicyBody at its own lowest version', () => {
    const b = base({ defaults: [ty('sh', 'kill <pid:int(1,99999)>')], deny: [blockEx('sh', 'reboot')] });
    const r = fold(b, [op([rm('kill <pid:int(1,99999)>'), block('halt')])]);
    expect(() => assertPolicyBody(r.body)).not.toThrow();
    expect(r.body.v).toBe(4);
  });
});
