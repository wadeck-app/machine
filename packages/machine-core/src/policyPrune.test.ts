import { describe, expect, it } from 'vitest';
import { checkPolicySize } from './policyBudget.js';
import { MAX_DOCUMENT_BYTES } from './document.js';
import { assertPolicyBody, type PolicyBody, type PolicyEntry } from './policy.js';
import { nextPolicyBody, nextPolicyBodyMany, nextPolicyBodyPruneExpired, nextPolicyBodyRemoveMany, nextPolicyBodyRenewMany } from './policyEdit.js';

// Expired entries are dropped from every new policy body BEFORE the size check (hold-for-approval.md, "Size cap"; threat-model.md, hard rule 4:
// removing a right that cannot be used any more widens nothing).

const TARGET = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const NOW = 1_800_000_000;
const ctx = { target: TARGET, adminKeyId: 'a'.repeat(32), now: NOW };
const exact = (command: string, limits?: PolicyEntry['limits']): PolicyEntry => ({ shell: 'sh', command, ...(limits ? { limits } : {}) });
const expired = (i: number): PolicyEntry => exact(`systemctl status some-long-service-name-${i}.service ${"x".repeat(700)}`, { expiresAt: NOW - 60 - i });
const live = (i: number): PolicyEntry => exact(`echo live ${i}`, { expiresAt: NOW + 3600 });

const policy = (defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 1,
  target: TARGET,
  version: 7,
  baseVersion: 6,
  adminKeyId: 'a'.repeat(32),
  issuedAt: NOW - 1000,
  notBefore: NOW - 1000,
  notAfter: NOW + 1000,
  defaults,
  peers: {},
  ...over,
});
const commands = (list: PolicyEntry[]): string[] => list.map((e) => e.command as string);

describe('nextPolicyBody (allow) drops the expired entries', () => {
  it('drops an expired entry, keeps a live one, a permanent one and one limited by calls only', () => {
    const current = policy([expired(1), live(1), exact('uptime'), exact('ls', { maxCalls: 1 })]);
    const r = nextPolicyBody(current, ctx, { kind: 'allow', entry: exact('echo new') });
    expect(r.changed).toBe(true);
    if (!r.changed) {
      return;
    }
    expect(commands(r.body.defaults)).toEqual(['echo live 1', 'uptime', 'ls', 'echo new']);
    expect(r.prunedExpired).toBe(1);
  });

  it('an entry that expires exactly now is NOT expired (the policy refuses only when now is past expiresAt)', () => {
    const r = nextPolicyBody(policy([exact('edge', { expiresAt: NOW })]), ctx, { kind: 'allow', entry: exact('echo new') });
    expect(r.changed && commands(r.body.defaults)).toEqual(['edge', 'echo new']);
    expect(r.changed && r.prunedExpired).toBe(0);
  });

  it('also prunes the own lists of peers and the default list when a peer list is edited', () => {
    const current = policy([expired(1), exact('id')], { peers: { [PEER]: [expired(2), exact('ls')] } });
    const r = nextPolicyBody(current, ctx, { kind: 'allow', entry: exact('pwd'), peer: PEER });
    expect(r.changed).toBe(true);
    if (!r.changed) {
      return;
    }
    expect(commands(r.body.defaults)).toEqual(['id']);
    expect(commands(r.body.peers[PEER] as PolicyEntry[])).toEqual(['ls', 'pwd']);
    expect(r.prunedExpired).toBe(2);
  });

  it('never touches a deny entry', () => {
    const deny = [{ shell: 'sh' as const, command: 'rm -rf /' }];
    const r = nextPolicyBody(policy([expired(1)], { v: 4, deny }), ctx, { kind: 'allow', entry: exact('pwd') });
    expect(r.changed && r.body.deny).toEqual(deny);
  });

  it('a renewal of an expired entry keeps the renewed entry', () => {
    const r = nextPolicyBody(policy([expired(1), expired(2)]), ctx, { kind: 'allow', renew: true, entry: exact(expired(1).command as string, { expiresAt: NOW + 600 }) });
    expect(r.changed).toBe(true);
    if (!r.changed) {
      return;
    }
    expect(r.body.defaults).toHaveLength(1);
    expect(r.body.defaults[0]).toMatchObject({ limits: { expiresAt: NOW + 600, renewals: 1 } });
    expect(r.prunedExpired).toBe(1);
  });

  it('nothing expired: prunedExpired is 0', () => {
    const r = nextPolicyBody(policy([exact('uptime')]), ctx, { kind: 'allow', entry: exact('pwd') });
    expect(r.changed && r.prunedExpired).toBe(0);
  });

  it('a removal removes only what was asked (no pruning)', () => {
    const r = nextPolicyBody(policy([expired(1), exact('ls')]), ctx, { kind: 'remove', command: 'ls' });
    expect(r.changed && commands(r.body.defaults)).toEqual([expired(1).command]);
    expect(r.changed && r.prunedExpired).toBe(0);
  });
});

describe('a policy of 100 expired and 5 live entries that was too large', () => {
  const many = (): PolicyBody => policy([...Array.from({ length: 100 }, (_, i) => expired(i)), ...Array.from({ length: 5 }, (_, i) => live(i))]);

  it('is over the cap as it is, and fits once the expired entries are dropped', () => {
    // Fixture guard: the policy must be too large for the test to prove anything.
    expect(checkPolicySize(many(), 'thinkcentre').over).toBe(true);
    const r = nextPolicyBodyMany(many(), ctx, [exact('echo new')]);
    expect(r.changed).toBe(true);
    if (!r.changed) {
      return;
    }
    expect(r.body.defaults).toHaveLength(6);
    expect(r.prunedExpired).toBe(100);
    expect(checkPolicySize(r.body, 'thinkcentre').over).toBe(false);
    expect(checkPolicySize(r.body, 'thinkcentre').bytes).toBeLessThan(MAX_DOCUMENT_BYTES);
    expect(() => assertPolicyBody(r.body)).not.toThrow();
  });
});

describe('nextPolicyBodyMany sums the pruned entries', () => {
  it('counts them once for the whole batch', () => {
    const r = nextPolicyBodyMany(policy([expired(1), expired(2)]), ctx, [exact('a'), exact('b')]);
    expect(r.changed && r.prunedExpired).toBe(2);
  });
});

describe('nextPolicyBodyRenewMany', () => {
  it('prunes the expired entries that are not renewed and keeps the renewed one', () => {
    const current = policy([expired(1), expired(2), live(1)]);
    const r = nextPolicyBodyRenewMany(current, ctx, [{ index: 1, shell: 'sh', text: expired(1).command as string }], { expiresAt: NOW + 600 });
    expect(r.body.defaults).toHaveLength(2);
    expect(r.body.defaults[0]).toMatchObject({ command: expired(1).command, limits: { expiresAt: NOW + 600, renewals: 1 } });
    expect(r.prunedExpired).toBe(1);
  });
});

describe('nextPolicyBodyRemoveMany', () => {
  it('removes only what was selected (indexes stay those the person read)', () => {
    const r = nextPolicyBodyRemoveMany(policy([expired(1), exact('ls')]), ctx, [{ index: 2, shell: 'sh', text: 'ls' }]);
    expect(commands(r.body.defaults)).toEqual([expired(1).command]);
    expect(r.prunedExpired).toBe(0);
  });
});

describe('nextPolicyBodyPruneExpired: sign a policy without the expired entries, no other change', () => {
  it('drops every expired entry of every list, keeps the rest in order, and the deny list', () => {
    const deny = [{ shell: 'sh' as const, command: 'rm -rf /' }];
    const current = policy([expired(1), exact('uptime'), live(1)], { v: 4, deny, peers: { [PEER]: [exact('ls'), expired(2)] } });
    const r = nextPolicyBodyPruneExpired(current, ctx);
    expect(r.changed).toBe(true);
    if (!r.changed) {
      return;
    }
    expect(commands(r.body.defaults)).toEqual(['uptime', 'echo live 1']);
    expect(commands(r.body.peers[PEER] as PolicyEntry[])).toEqual(['ls']);
    expect(r.body.deny).toEqual(deny);
    expect(r.body).toMatchObject({ version: 8, baseVersion: 7, issuedAt: NOW });
    expect(r.prunedExpired).toBe(2);
    expect(r.removed.map((e) => e.command)).toEqual([expired(1).command, expired(2).command]);
    expect(() => assertPolicyBody(r.body)).not.toThrow();
  });

  it('nothing expired: nothing to sign', () => {
    expect(nextPolicyBodyPruneExpired(policy([exact('uptime'), live(1)]), ctx)).toEqual({ changed: false, reason: 'nothing-expired' });
  });

  it('no policy: says so loudly', () => {
    expect(() => nextPolicyBodyPruneExpired(undefined, ctx)).toThrow(/no policy/);
  });

  it('another machine policy is refused', () => {
    expect(() => nextPolicyBodyPruneExpired(policy([expired(1)]), { ...ctx, target: PEER })).toThrow(/another machine/);
  });
});

describe('prunedEntries: WHICH entries an edit dropped (the page and the CLI name them)', () => {
  it('an allow lists the dropped entries (default list, then own lists), none when nothing expired', () => {
    const current = policy([expired(1), exact('uptime')], { peers: { [PEER]: [expired(2), exact('ls')] } });
    const r = nextPolicyBody(current, ctx, { kind: 'allow', entry: exact('pwd'), peer: PEER });
    expect(r.changed && r.prunedEntries.map((e) => e.command)).toEqual([expired(2).command, expired(1).command]);
    expect(r.changed && r.prunedEntries.length).toBe(r.changed && r.prunedExpired);
    const none = nextPolicyBody(policy([exact('uptime')]), ctx, { kind: 'allow', entry: exact('pwd') });
    expect(none.changed && none.prunedEntries).toEqual([]);
  });

  it('a batch and a renewal list them too', () => {
    const many = nextPolicyBodyMany(policy([expired(1), expired(2)]), ctx, [exact('a'), exact('b')]);
    expect(many.changed && many.prunedEntries.map((e) => e.command)).toEqual([expired(1).command, expired(2).command]);
    const renew = nextPolicyBodyRenewMany(policy([expired(1), expired(2), live(1)]), ctx, [{ index: 1, shell: 'sh', text: expired(1).command as string }], { expiresAt: NOW + 600 });
    expect(renew.prunedEntries.map((e) => e.command)).toEqual([expired(2).command]);
  });

  it('a removal drops nothing else', () => {
    const r = nextPolicyBodyRemoveMany(policy([expired(1), exact('ls')]), ctx, [{ index: 2, shell: 'sh', text: 'ls' }]);
    expect(r.prunedEntries).toEqual([]);
  });
});
