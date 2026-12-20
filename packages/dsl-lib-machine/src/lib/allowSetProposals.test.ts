import { encryptAdminKey, generateSigningKeyPair, keyId, nextPolicyBodyMany as coreMany, entryFromText as coreEntryFromText, signPolicy as coreSignPolicy, type CommandAlias, type PolicyBody, type SignedPolicy } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import type { AllowContext } from './allowFlow.js';
import { prepareBatch } from './allowFlow.js';
import { aliasesOfSelection, aliasTicks, entryAsBatchRow, prepareSetAllow, type AllowSet, type AllowSetEntry } from './allowSetFlow.js';
import { groupSelection } from './batchAllow.js';

// #388, the page: the entries of a set that use a PROPOSED alias are signed together with the definitions they use, in the SAME body (one signature): table = current + those
// definitions, sorted. A definition no ticked entry uses is not added; a name the table now defines with another text refuses the signing with the fix.

const NOW = Math.floor(Date.now() / 1000);
const SELF = '22222222-2222-4222-8222-222222222222';
const SET_ID = '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const FLOW = '/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow';
const SBX = '/usr/bin/sbx';
const admin = generateSigningKeyPair();
const ADMIN_KEY_ID = keyId(admin.publicKey);

const signedBase = (version: number, over: Partial<PolicyBody> = {}): SignedPolicy =>
  coreSignPolicy({ v: over.aliases === undefined ? 1 : 5, target: SELF, version, baseVersion: version - 1, adminKeyId: ADMIN_KEY_ID, issuedAt: NOW - 60, notBefore: NOW - 60, notAfter: NOW + 86400, defaults: [], peers: {}, ...over }, admin.privateKeyPkcs8);
const context = (over: Partial<AllowContext> = {}): AllowContext => ({ ok: true, target: { uuid: SELF, name: 'desktop' }, toSelf: true, policyMode: 'admin', adminKeyId: ADMIN_KEY_ID, adminPublicKey: admin.publicKey, current: null, source: 'installed on this machine', delivery: 'install', ...over });

const entry = (index: number, text: string, over: Partial<AllowSetEntry> = {}): AllowSetEntry => ({ index, id: `entry-${index}`, shell: 'sh', text, kind: text.includes('<label') || text.includes(':') ? 'typed' : 'exact', hintText: '5 calls', times: 5, status: 'new', pickable: true, selected: true, ...over });
const typedShow = entry(2, '<@flow> show <id:name>', { kind: 'typed', proposed: ['flow'], expanded: `${FLOW} show <id:name>` });
const E = [entry(1, '<@flow> status', { proposed: ['flow'], expanded: `${FLOW} status` }), typedShow, entry(3, '<@sbx> list', { proposed: ['sbx'], expanded: `${SBX} list` }), entry(4, 'uptime')];
const DEFS: CommandAlias[] = [{ name: 'flow', text: FLOW }, { name: 'sbx', text: SBX }];
const set = (over: Partial<AllowSet> = {}): AllowSet => ({ id: SET_ID, name: 'flow remote', peer: SELF, peerText: 'laptop', digest: 'a'.repeat(12), secondsLeft: 3600, machine: { uuid: SELF, name: 'desktop' }, entries: E, lookNote: '', proposedAliases: [{ name: 'flow', text: FLOW, usedBy: [1, 2], pickable: true }, { name: 'sbx', text: SBX, usedBy: [3], pickable: true }], ...over });

describe('aliasesOfSelection: the definitions the ticked entries use, and nothing else', () => {
  it('is the definitions of the aliases the picked entries propose, sorted', () => {
    expect(aliasesOfSelection(set(), [E[2] as AllowSetEntry, E[0] as AllowSetEntry])).toEqual(DEFS);
    expect(aliasesOfSelection(set(), [E[0] as AllowSetEntry, E[1] as AllowSetEntry])).toEqual([{ name: 'flow', text: FLOW }]);
  });
  it('an entry with no proposed alias adds nothing; a set that proposes nothing neither', () => {
    expect(aliasesOfSelection(set(), [E[3] as AllowSetEntry])).toEqual([]);
    expect(aliasesOfSelection(set({ proposedAliases: undefined }), [E[0] as AllowSetEntry])).toEqual([]);
  });
});

describe('prepareSetAllow with proposed definitions', () => {
  it('signs the entries AND the definitions they use in ONE body, equal to what machine-core signs', async () => {
    const picked = [E[0] as AllowSetEntry, E[1] as AllowSetEntry];
    const prepared = await prepareSetAllow(context(), picked, { mode: 'hints' }, NOW, aliasesOfSelection(set(), picked));
    expect(prepared.body.aliases).toEqual([{ name: 'flow', text: FLOW }]);
    expect(prepared.body.v).toBe(5);
    expect(prepared.addedAliases).toEqual([{ name: 'flow', text: FLOW }]);
    expect(prepared.added.map((e) => e.command ?? e.template)).toEqual(['<@flow> status', '<@flow> show <id:name>']);
    const core = coreMany(undefined, { target: SELF, adminKeyId: ADMIN_KEY_ID, now: NOW }, [coreEntryFromText('<@flow> status', 'sh', { maxCalls: 5 }, [DEFS[0] as CommandAlias]), coreEntryFromText('<@flow> show <id:name>', 'sh', { maxCalls: 5 }, [DEFS[0] as CommandAlias])], [DEFS[0] as CommandAlias]);
    expect(core.changed && prepared.body).toEqual(core.changed && core.body);
  });

  it('merges with the table of the policy it starts from, sorted', async () => {
    const current = signedBase(3, { aliases: [{ name: 'ps', text: '/bin/ps' }] });
    const picked = [E[0] as AllowSetEntry, E[2] as AllowSetEntry];
    const prepared = await prepareSetAllow(context({ current }), picked, { mode: 'hints' }, NOW, aliasesOfSelection(set(), picked));
    expect(prepared.body.aliases?.map((a) => a.name)).toEqual(['flow', 'ps', 'sbx']);
    expect(prepared.body.version).toBe(4);
  });

  it('a name the policy defines NOW with another text refuses the whole signing with the fix, nothing is built', async () => {
    const current = signedBase(3, { aliases: [{ name: 'flow', text: '/other/flow' }] });
    await expect(prepareSetAllow(context({ current }), [E[0] as AllowSetEntry], { mode: 'hints' }, NOW, [DEFS[0] as CommandAlias])).rejects.toThrow(/<@flow>[\s\S]*machine admin cmd-alias set[\s\S]*Nothing was signed/);
  });

  it('with no definition the behaviour is unchanged (an alias the policy defines)', async () => {
    const current = signedBase(3, { aliases: [DEFS[0] as CommandAlias] });
    const prepared = await prepareSetAllow(context({ current }), [E[0] as AllowSetEntry], { mode: 'hints' }, NOW);
    expect(prepared.addedAliases).toEqual([]);
    expect(prepared.body.aliases).toEqual([DEFS[0]]);
  });

  it('an entry that names an alias nobody defines is refused with the cause (never signed as a literal)', async () => {
    await expect(prepareSetAllow(context(), [E[0] as AllowSetEntry], { mode: 'hints' }, NOW)).rejects.toThrow(/unknown command alias <@flow>/);
  });
});

describe('the batch of the Requests page: set entries become rows that carry their definitions', () => {
  const A = { uuid: SELF, name: 'desktop' };

  it('entryAsBatchRow carries the definitions of the aliases the entry proposes', () => {
    expect(entryAsBatchRow(set(), E[0] as AllowSetEntry).aliasDefs).toEqual([{ name: 'flow', text: FLOW }]);
    expect(entryAsBatchRow(set(), E[3] as AllowSetEntry).aliasDefs).toBeUndefined();
  });

  it('groupSelection collects the definitions of the selected rows only, each once, sorted by name', () => {
    const rows = [entryAsBatchRow(set(), E[2] as AllowSetEntry), entryAsBatchRow(set(), E[0] as AllowSetEntry), entryAsBatchRow(set(), E[1] as AllowSetEntry)];
    const [group] = groupSelection(rows);
    expect(group?.aliases).toEqual(DEFS);
    expect(groupSelection([entryAsBatchRow(set(), E[3] as AllowSetEntry)])[0]?.aliases).toEqual([]);
  });

  it('prepareBatch signs the definitions with the entries of the machine (one body), nothing for an unused one', async () => {
    const rows = [entryAsBatchRow(set(), E[0] as AllowSetEntry), entryAsBatchRow(set(), E[1] as AllowSetEntry)];
    const [group] = groupSelection(rows);
    const [prepared] = await prepareBatch([{ context: context(), entries: group?.entries ?? [], addAliases: group?.aliases ?? [] }], {}, NOW);
    expect(prepared?.changed).toBe(true);
    expect(prepared?.body?.aliases).toEqual([{ name: 'flow', text: FLOW }]);
    expect(prepared?.body?.defaults.map((e) => e.command ?? e.template)).toEqual(['<@flow> status', '<@flow> show <id:name>']);
  });

  it('two sets that propose the SAME name with DIFFERENT texts cannot be signed together: refused, naming both and the fix', async () => {
    const other = set({ id: '1a4e28ba-2fa1-4d3b-a3f4-0123456789ab', proposedAliases: [{ name: 'flow', text: '/usr/bin/flow', usedBy: [1], pickable: true }] });
    const rows = [entryAsBatchRow(set(), E[0] as AllowSetEntry), entryAsBatchRow(other, E[0] as AllowSetEntry)];
    await expect(prepareBatch(groupSelection(rows).map((g) => ({ context: context({ target: A }), entries: g.entries, addAliases: g.aliases })), {}, NOW)).rejects.toThrow(/<@flow>[\s\S]*different texts[\s\S]*one set at a time/);
  });

  it('a renewal in the same batch still gets the definitions (the entries are built with the table they are signed with)', async () => {
    const [group] = groupSelection([entryAsBatchRow(set(), E[0] as AllowSetEntry), { id: 'r', machine: A, shell: 'sh', command: 'uptime', renewal: { entry: 'uptime', own: false } as never }]);
    const current = signedBase(3, { defaults: [{ shell: 'sh', command: 'uptime', limits: { expiresAt: NOW - 10 } }] });
    const [prepared] = await prepareBatch([{ context: context({ current }), entries: group?.entries ?? [], addAliases: group?.aliases ?? [] }], {}, NOW);
    expect(prepared?.body?.aliases).toEqual([{ name: 'flow', text: FLOW }]);
  });
});

describe('D-alias-as-entry-row: an alias is ticked like a command', () => {
  const full = (over: Partial<AllowSet> = {}): AllowSet => set({ proposedAliases: [{ name: 'flow', text: FLOW, usedBy: [1, 2], pickable: true }, { name: 'sbx', text: SBX, usedBy: [3], pickable: true }, { name: 'solo', text: '/bin/solo', usedBy: [], pickable: true }, { name: 'bad', text: '/bin/bad', usedBy: [], pickable: false, note: 'the policy defines it otherwise' }], ...over });

  it('aliasesOfSelection adds the explicitly ticked aliases to the ones the picked entries use (once, sorted), never a non pickable or unknown one', () => {
    expect(aliasesOfSelection(full(), [], ['solo'])).toEqual([{ name: 'solo', text: '/bin/solo' }]);
    expect(aliasesOfSelection(full(), [E[0] as AllowSetEntry], ['flow', 'solo'])).toEqual([{ name: 'flow', text: FLOW }, { name: 'solo', text: '/bin/solo' }]);
    expect(aliasesOfSelection(full(), [], ['bad', 'nope'])).toEqual([]);
  });

  it('aliasTicks: ticking an entry that uses an alias signs it and LOCKS it while any ticked entry uses it', () => {
    const t = aliasTicks(full(), new Set([1]), new Set());
    expect([...t.signed]).toEqual(['flow']);
    expect(t.lockedBy.get('flow')).toEqual([1]);
    expect(t.lockedBy.has('sbx')).toBe(false);
  });

  it('aliasTicks: a ticked alias with no ticked entry is explicit (free), an unticked entry unlocks it; a non pickable one is never signed', () => {
    const t = aliasTicks(full(), new Set([3]), new Set(['solo', 'bad']));
    expect([...t.signed].sort()).toEqual(['sbx', 'solo']);
    expect(t.lockedBy.get('sbx')).toEqual([3]);
    expect(t.lockedBy.has('solo')).toBe(false);
    const none = aliasTicks(full(), new Set(), new Set(['flow']));
    expect([...none.signed]).toEqual(['flow']);
    expect(none.lockedBy.size).toBe(0);
  });

  it('aliasTicks: the locks come from the pickable ticked entries only (an entry that is already allowed locks nothing)', () => {
    const allowed = full({ entries: E.map((e) => (e.index === 1 ? { ...e, status: 'already-allowed' as const, pickable: false } : e)) });
    expect(aliasTicks(allowed, new Set([1]), new Set()).signed.size).toBe(0);
  });

  it('prepareSetAllow signs ONE alias with no entry at all: version + 1, table = current + it, entries unchanged', async () => {
    const prepared = await prepareSetAllow(context({ current: signedBase(3, { defaults: [{ shell: 'sh', command: 'uptime' }] }) }), [], { mode: 'hints' }, NOW, [{ name: 'solo', text: '/bin/solo' }]);
    expect(prepared.addedAliases).toEqual([{ name: 'solo', text: '/bin/solo' }]);
    expect(prepared.added).toEqual([]);
    expect(prepared.body).toMatchObject({ v: 5, version: 4, baseVersion: 3, aliases: [{ name: 'solo', text: '/bin/solo' }] });
    expect(prepared.body.defaults).toHaveLength(1);
  });

  it('prepareSetAllow with no entry and no alias is refused with the way out', async () => {
    await expect(prepareSetAllow(context(), [], { mode: 'hints' }, NOW)).rejects.toThrow(/tick at least one entry or one alias.*Nothing was signed/s);
  });

  it('the batch signs an alias ticked alone for its machine (no row at all), once, with the entries of other rows', async () => {
    const aliasOnly = [{ machine: { uuid: SELF, name: 'desktop' }, aliases: [{ name: 'solo', text: '/bin/solo' }] }];
    const [onlyAlias] = groupSelection([], aliasOnly);
    expect(onlyAlias).toMatchObject({ rows: [], entries: [], aliases: [{ name: 'solo', text: '/bin/solo' }] });
    const [mixed] = groupSelection([entryAsBatchRow(set(), E[0] as AllowSetEntry)], [...aliasOnly, { machine: { uuid: SELF, name: 'desktop' }, aliases: [{ name: 'solo', text: '/bin/solo' }, { name: 'flow', text: FLOW }] }]);
    expect(mixed?.aliases).toEqual([{ name: 'flow', text: FLOW }, { name: 'solo', text: '/bin/solo' }]);
    const [prepared] = await prepareBatch([{ context: context(), entries: onlyAlias?.entries ?? [], addAliases: onlyAlias?.aliases ?? [] }], {}, NOW);
    expect(prepared?.changed).toBe(true);
    expect(prepared?.body?.aliases).toEqual([{ name: 'solo', text: '/bin/solo' }]);
    expect(prepared?.addedAliases).toEqual([{ name: 'solo', text: '/bin/solo' }]);
  });

  it('the batch with a renewal whose entry is skipped still signs the ticked alias', async () => {
    const current = signedBase(3, { defaults: [{ shell: 'sh', command: 'uptime' }] });
    const [prepared] = await prepareBatch([{ context: context({ current }), entries: [{ shell: 'sh', command: 'uptime', renewal: { entry: 'uptime', own: false } as never }], addAliases: [{ name: 'solo', text: '/bin/solo' }] }], {}, NOW);
    expect(prepared?.changed).toBe(true);
    expect(prepared?.body?.aliases).toEqual([{ name: 'solo', text: '/bin/solo' }]);
  });
});
