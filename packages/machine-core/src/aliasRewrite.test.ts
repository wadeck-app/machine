import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { assertPolicyBody, type DenyEntry, type PolicyBody, type PolicyEntry } from './policy.js';
import { rewriteAliases } from './aliasRewrite.js';

// One signature may CHANGE or DROP aliases of a policy (MACH-292): the review data is the same as `cmd-alias set`, a drop takes the entries that use it.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const KEY = keyId(generateSigningKeyPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY, now: NOW, machineName: 'box' };

const exact = (command: string): PolicyEntry => ({ shell: 'sh', command });
const typed = (template: string): PolicyEntry => ({ shell: 'sh', template });

const current = (over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 5,
  target: TARGET,
  version: 4,
  baseVersion: 3,
  adminKeyId: KEY,
  issuedAt: NOW - 100,
  notBefore: NOW - 100,
  notAfter: NOW + 3600,
  defaults: [exact('<@sbx> list'), typed('<@flow> show <id:name>'), exact('uptime')],
  peers: { [PEER]: [exact('<@sbx> ps')] },
  aliases: [
    { name: 'flow', text: '/old/bin/flow' },
    { name: 'sbx', text: '/usr/bin/sbx' },
  ],
  ...over,
});

describe('rewriteAliases', () => {
  it('replaces a text: the review has the old and the new text and every use before and after, the version stays the one it starts from', () => {
    const r = rewriteAliases(current(), ctx, { replace: [{ name: 'flow', text: '/new/bin/flow' }], drop: [] });
    expect(r.replaced).toHaveLength(1);
    expect(r.replaced[0]).toMatchObject({ name: 'flow', before: '/old/bin/flow', after: '/new/bin/flow', widens: true });
    expect(r.replaced[0]?.uses[0]).toMatchObject({ list: 'defaults', index: 2, before: '/old/bin/flow show <id:name>', after: '/new/bin/flow show <id:name>' });
    expect(r.body?.aliases).toContainEqual({ name: 'flow', text: '/new/bin/flow' });
    expect(r.body?.version).toBe(4);
    expect(r.body?.baseVersion).toBe(3);
    expect(r.body?.defaults).toHaveLength(3);
  });

  it('a same text or an alias the policy lacks is no replacement', () => {
    const r = rewriteAliases(current(), ctx, { replace: [{ name: 'flow', text: '/old/bin/flow' }, { name: 'nope', text: '/x/nope' }], drop: [] });
    expect(r.replaced).toEqual([]);
    expect(r.body).toEqual(current());
  });

  it('drops an alias and every entry that uses it, default and own lists, and lists them', () => {
    const r = rewriteAliases(current(), ctx, { replace: [], drop: ['sbx'] });
    expect(r.dropped).toHaveLength(1);
    expect(r.dropped[0]).toMatchObject({ name: 'sbx', text: '/usr/bin/sbx' });
    expect(r.dropped[0]?.uses.map((u) => `${u.list}#${u.index}`)).toEqual(['defaults#1', `${PEER}#1`]);
    expect(r.body?.aliases).toEqual([{ name: 'flow', text: '/old/bin/flow' }]);
    expect(r.body?.defaults.map((e) => e.command ?? e.template)).toEqual(['<@flow> show <id:name>', 'uptime']);
    expect(r.body?.peers[PEER]).toEqual([]);
    expect(r.dropped[0]?.emptiedPeerLists).toEqual([PEER]);
    expect(() => assertPolicyBody(r.body as PolicyBody)).not.toThrow();
    expect(r.body?.version).toBe(4);
  });

  it('dropping an alias nothing defines is no change; the last alias dropped leaves a policy with no table', () => {
    expect(rewriteAliases(current(), ctx, { replace: [], drop: ['nope'] }).dropped).toEqual([]);
    const only = current({ aliases: [{ name: 'sbx', text: '/usr/bin/sbx' }], defaults: [exact('uptime')], peers: {} });
    expect(rewriteAliases(only, ctx, { replace: [], drop: ['sbx'] }).body?.aliases).toBeUndefined();
  });

  it('refuses to drop an alias a block uses (removing a block widens), naming the block and the fix', () => {
    const deny: DenyEntry[] = [{ shell: 'sh', command: '<@sbx> rm' } as DenyEntry];
    expect(() => rewriteAliases(current({ deny }), ctx, { replace: [], drop: ['sbx'] })).toThrow(/<@sbx>[\s\S]*block[\s\S]*machine admin block[\s\S]*Nothing was signed/);
  });

  it('refuses a name that is both replaced and dropped', () => {
    expect(() => rewriteAliases(current(), ctx, { replace: [{ name: 'flow', text: '/new/bin/flow' }], drop: ['flow'] })).toThrow(/both/);
  });

  it('with no change returns the policy as it is', () => {
    const c = current();
    const r = rewriteAliases(c, ctx, { replace: [], drop: [] });
    expect(r).toMatchObject({ replaced: [], dropped: [] });
    expect(r.body).toEqual(c);
  });
});
