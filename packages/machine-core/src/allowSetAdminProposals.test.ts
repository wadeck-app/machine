import { describe, expect, it } from 'vitest';
import { aliasesToSign, planSetEntries } from './allowSetAdmin.js';
import type { CommandAlias } from './commandAlias.js';
import { parseManifest, type Manifest } from './manifest.js';
import type { PolicyBody, PolicyEntry } from './policy.js';
import { entryFromText, nextPolicyBodyMany } from './policyEdit.js';

// #388, admin side: the entries of a set that use a proposed alias are planned with current table + proposals; ticking them signs the definitions they use in the SAME
// body (one signature); a definition no ticked entry uses is never added; a definition that now conflicts with the table is refused (re-read at signing).

const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const NOW = 1_800_000_000;
const FLOW = '/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow';
const SBX = '/usr/bin/sbx';
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'flow-status', shell: 'sh', text: '<@flow> status', ...over });
function manifestOf(entries: unknown[], aliases: unknown): Manifest {
  const r = parseManifest(JSON.stringify({ v: 1, name: 'flow remote', aliases, entries }), 'sh');
  if (!r.ok) throw new Error(r.errors.map((e) => e.message).join(' | '));
  return r.manifest;
}
const policyOf = (defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => ({ v: 1, target: SELF, version: 3, baseVersion: 2, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 100_000, defaults, peers: {}, ...over });
const ctx = { target: SELF, adminKeyId: 'k', now: NOW };
const both: CommandAlias[] = [
  { name: 'flow', text: FLOW },
  { name: 'sbx', text: SBX },
];

describe('planSetEntries with proposals', () => {
  const m = manifestOf([entry(), entry({ id: 'sbx', text: '<@sbx> list' }), entry({ id: 'plain', text: 'ls' })], both);

  it('an entry that uses a proposed alias is new and pickable, with the full expansion and the names proposed', () => {
    const plan = planSetEntries(m.entries, [], policyOf([]), NOW, 'posix', m.aliases);
    expect(plan.map((p) => p.status)).toEqual(['new', 'new', 'new']);
    expect(plan[0]).toMatchObject({ pickable: true, expanded: `${FLOW} status`, proposed: ['flow'] });
    expect(plan[2]?.proposed).toBeUndefined();
  });

  it('works with no policy on record', () => {
    const plan = planSetEntries(m.entries, [], undefined, NOW, 'posix', m.aliases);
    expect(plan[1]).toMatchObject({ status: 'new', pickable: true, proposed: ['sbx'], expanded: `${SBX} list` });
  });

  it('without the proposals the same entry is refused (the alias is nowhere)', () => {
    const plan = planSetEntries(m.entries, [], policyOf([]), NOW, 'posix');
    expect(plan[0]).toMatchObject({ status: 'refused', pickable: false });
  });

  it('a name the policy now defines with ANOTHER text refuses the entry, with the fix (the table is re-read at signing)', () => {
    const plan = planSetEntries(m.entries, [], policyOf([], { v: 5, aliases: [{ name: 'flow', text: '/other/flow' }] }), NOW, 'posix', m.aliases);
    expect(plan[0]).toMatchObject({ status: 'refused', pickable: false });
    expect(plan[0]?.note).toContain('<@flow>');
    expect(plan[0]?.note).toContain('machine admin cmd-alias set');
    expect(plan[1]?.status).toBe('new');
  });

  it('the same text in the policy is not a proposal any more', () => {
    const plan = planSetEntries(m.entries, [], policyOf([], { v: 5, aliases: [{ name: 'flow', text: FLOW }] }), NOW, 'posix', m.aliases);
    expect(plan[0]).toMatchObject({ status: 'new', pickable: true });
    expect(plan[0]?.proposed).toBeUndefined();
  });

  it('the deny list is matched on the expansion', () => {
    const plan = planSetEntries(m.entries, [], policyOf([], { v: 4, deny: [{ shell: 'sh', command: `${FLOW} status` }] }), NOW, 'posix', m.aliases);
    expect(plan[0]).toMatchObject({ status: 'refused', pickable: false });
    expect(plan[0]?.note).toMatch(/deny list/);
  });

  it('an entry already allowed under its full line is already allowed (nothing to sign)', () => {
    const plan = planSetEntries(m.entries, [], policyOf([{ shell: 'sh', command: `${FLOW} status` }]), NOW, 'posix', m.aliases);
    expect(plan[0]).toMatchObject({ status: 'already-allowed', pickable: false });
  });
});

describe('aliasesToSign', () => {
  const m = manifestOf([entry(), entry({ id: 'sbx', text: '<@sbx> list' }), entry({ id: 'plain', text: 'ls' })], both);
  const plan = planSetEntries(m.entries, [], policyOf([]), NOW, 'posix', m.aliases);

  it('is the definitions that the ticked entries use, sorted, and nothing else', () => {
    expect(aliasesToSign(plan, [1], m.aliases)).toEqual([{ name: 'flow', text: FLOW }]);
    expect(aliasesToSign(plan, [2, 1], m.aliases)).toEqual(both);
    expect(aliasesToSign(plan, [3], m.aliases)).toEqual([]);
  });

  it('is empty when the manifest proposes nothing', () => {
    expect(aliasesToSign(plan, [1], undefined)).toEqual([]);
  });
});

describe('nextPolicyBodyMany with definitions to add', () => {
  const build = (table: readonly CommandAlias[], texts: string[]): PolicyEntry[] => texts.map((t) => entryFromText(t, 'sh', undefined, table));

  it('ONE body: the table is current + the definitions, sorted, entries in alias form, version 5', () => {
    const current = policyOf([], { v: 5, aliases: [{ name: 'ps', text: '/bin/ps' }] });
    const table = [...(current.aliases ?? []), ...both].sort((a, b) => (a.name < b.name ? -1 : 1));
    const edit = nextPolicyBodyMany(current, ctx, build(table, ['<@flow> status', '<@sbx> list']), both);
    if (!edit.changed) throw new Error('expected a change');
    expect(edit.body.aliases?.map((a) => a.name)).toEqual(['flow', 'ps', 'sbx']);
    expect(edit.body.aliases?.find((a) => a.name === 'flow')?.text).toBe(FLOW);
    expect(edit.body.v).toBe(5);
    expect(edit.body.version).toBe(4);
    expect(edit.body.baseVersion).toBe(3);
    expect(edit.addedAliases).toEqual(both);
    expect(edit.body.defaults.map((e) => (e as { command?: string }).command)).toEqual(['<@flow> status', '<@sbx> list']);
  });

  it('with no policy yet: version 1 edited from 0, the table holds the definitions', () => {
    const edit = nextPolicyBodyMany(undefined, ctx, build(both, ['<@flow> status']), [both[0] as CommandAlias]);
    if (!edit.changed) throw new Error('expected a change');
    expect(edit.body).toMatchObject({ version: 1, baseVersion: 0, v: 5, aliases: [{ name: 'flow', text: FLOW }] });
  });

  it('a definition with the SAME text is a no-op: not added twice, not reported', () => {
    const current = policyOf([], { v: 5, aliases: [{ name: 'flow', text: FLOW }] });
    const edit = nextPolicyBodyMany(current, ctx, build(current.aliases ?? [], ['<@flow> status']), both.slice(0, 1));
    if (!edit.changed) throw new Error('expected a change');
    expect(edit.body.aliases).toEqual([{ name: 'flow', text: FLOW }]);
    expect(edit.addedAliases).toEqual([]);
  });

  it('a definition with ANOTHER text than the table now has refuses the whole signing, naming the fix', () => {
    const current = policyOf([], { v: 5, aliases: [{ name: 'flow', text: '/other/flow' }] });
    expect(() => nextPolicyBodyMany(current, ctx, build(current.aliases ?? [], ['<@flow> status']), [{ name: 'flow', text: FLOW }])).toThrow(/<@flow>.*another text.*cmd-alias set.*Nothing was signed|Nothing was signed/s);
  });

  it('more than 32 aliases after the merge is refused before anything is built', () => {
    const many = Array.from({ length: 32 }, (_, i) => ({ name: `a${String(i).padStart(2, '0')}`, text: 'x' }));
    const current = policyOf([], { v: 5, aliases: many });
    expect(() => nextPolicyBodyMany(current, ctx, build(both, ['<@flow> status']), [both[0] as CommandAlias])).toThrow(/limit is 32/);
  });

  it('nothing is signed for definitions alone: every ticked entry already allowed is `already-allowed`', () => {
    const current = policyOf([{ shell: 'sh', command: `${FLOW} status` }]);
    const edit = nextPolicyBodyMany(current, ctx, [entryFromText(`${FLOW} status`, 'sh')], both);
    expect(edit.changed).toBe(false);
  });

  it('an entry that uses an alias neither in the table nor added is refused (never signed as a literal)', () => {
    expect(() => nextPolicyBodyMany(policyOf([]), ctx, build(both, ['<@flow> status']), [both[1] as CommandAlias])).toThrow(/unknown command alias <@flow>|unknown command alias/);
  });

  it('without definitions the behaviour is unchanged (no addedAliases noise)', () => {
    const edit = nextPolicyBodyMany(policyOf([]), ctx, [entryFromText('uptime', 'sh')]);
    if (!edit.changed) throw new Error('expected a change');
    expect(edit.addedAliases).toEqual([]);
    expect(edit.body.v).toBe(1);
    expect('aliases' in edit.body).toBe(false);
  });
});

describe('the admin view of a stored set carries the proposed definitions', () => {
  it('parseSetView keeps them (from the strict parser of the manifest), sorted', async () => {
    const { manifestToWire, allowSetDigest } = await import('./allowSet.js');
    const { parseSetView } = await import('./requestsList.js');
    const m = manifestOf([entry()], both.slice().reverse());
    const view = parseSetView({ id: SELF, peer: '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab', peerName: 'caller', digest: allowSetDigest(m), name: m.name, createdAt: NOW, expiresAt: NOW + 100, declined: [], manifest: manifestToWire(m) });
    expect(view?.aliases).toEqual(both);
    expect(view?.entries[0]?.byManifest).toEqual(['flow']);
  });
});
