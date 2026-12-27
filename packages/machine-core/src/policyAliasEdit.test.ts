import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { applyPolicy, assertPolicyBody, signPolicy, type DenyEntry, type PolicyBody, type PolicyEntry } from './policy.js';
import {
  entryFromText,
  nextCommandAliasBody,
  nextDenyBody,
  nextPolicyBody,
  nextPolicyBodyMany,
  nextPolicyBodyPruneExpired,
  nextPolicyBodyRemoveMany,
  nextPolicyBodyRenewMany,
  unallowableCommand,
} from './policyEdit.js';
import type { CommandAlias } from './commandAlias.js';

// Command aliases (command-aliases.md sections 5, 6, 7): every constructor of a body keeps the table; the alias editor shows every use before and after.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const KEY = keyId(generateSigningKeyPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY, now: NOW, machineName: 'box' };

const FLOW = '/home/me/.nvm/bin/node /home/me/.nvm/bin/flow';
const ALIASES: CommandAlias[] = [
  { name: 'flow', text: FLOW },
  { name: 'sbx', text: '/usr/bin/sbx' },
];
const exact = (command: string, limits?: PolicyEntry['limits']): PolicyEntry => ({ shell: 'sh', command, ...(limits ? { limits } : {}) });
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
  aliases: ALIASES,
  ...over,
});

describe('entryFromText with a table of aliases', () => {
  it('keeps the alias form in the entry: exact when the expansion is plain text, typed when it holds a placeholder', () => {
    expect(entryFromText('<@sbx> list', 'sh', undefined, ALIASES)).toEqual({ shell: 'sh', command: '<@sbx> list' });
    expect(entryFromText('<@flow> show <id:name>', 'sh', undefined, ALIASES)).toEqual({ shell: 'sh', template: '<@flow> show <id:name>' });
  });

  it('without the alias defined it refuses and says how to define it', () => {
    expect(() => entryFromText('<@sbx> list', 'sh')).toThrow(/unknown command alias <@sbx>/);
    expect(() => entryFromText('<@sbx> list', 'sh')).toThrow(/cmd-alias set/);
  });

  it('refuses a glued or reserved <@ in an entry', () => {
    expect(() => entryFromText('echo a<@sbx>', 'sh', undefined, ALIASES)).toThrow(/whole token/);
    expect(() => entryFromText('<@sbx:int> list', 'sh', undefined, ALIASES)).toThrow(/reserved for alias parameters/);
  });

  it('a typed entry whose alias text is not a valid fixed word is refused, naming the alias', () => {
    const quoted: CommandAlias[] = [{ name: 'q', text: "/usr/bin/sbx --x='a b'" }];
    expect(() => entryFromText('<@q> show <id:name>', 'sh', undefined, quoted)).toThrow(/<@q>/);
    expect(entryFromText('<@q> list', 'sh', undefined, quoted)).toEqual({ shell: 'sh', command: '<@q> list' });
  });
});

describe('every constructor of a body carries the aliases (T-141, five sites)', () => {
  const edits: Array<[string, (c: PolicyBody) => PolicyBody]> = [
    ['allow', (c) => (nextPolicyBody(c, ctx, { kind: 'allow', entry: exact('hostname') }) as { body: PolicyBody }).body],
    ['allow with an alias entry', (c) => (nextPolicyBody(c, ctx, { kind: 'allow', entry: exact('<@sbx> status') }) as { body: PolicyBody }).body],
    ['remove', (c) => (nextPolicyBody(c, ctx, { kind: 'remove', index: 3 }) as { body: PolicyBody }).body],
    ['allow for a peer', (c) => (nextPolicyBody(c, ctx, { kind: 'allow', entry: exact('hostname'), peer: PEER }) as { body: PolicyBody }).body],
    ['many', (c) => (nextPolicyBodyMany(c, ctx, [exact('hostname'), exact('<@sbx> status')]) as { body: PolicyBody }).body],
    ['remove many', (c) => nextPolicyBodyRemoveMany(c, ctx, [{ index: 3, shell: 'sh', text: 'uptime' }]).body],
    ['renew many', (c) => nextPolicyBodyRenewMany(c, ctx, [{ index: 1, shell: 'sh', text: '<@sbx> list' }], { maxCalls: 3 }).body],
    ['prune', (c) => (nextPolicyBodyPruneExpired(c, ctx) as { body: PolicyBody }).body],
    ['block', (c) => (nextDenyBody(c, ctx, { kind: 'block', entry: { shell: 'sh', command: 'reboot' } }) as { body: PolicyBody }).body],
  ];
  const withExpired = current({ defaults: [exact('<@sbx> list'), typed('<@flow> show <id:name>'), exact('uptime', { expiresAt: NOW - 10 })] });
  it.each(edits)('%s', (_name, edit) => {
    const body = edit(_name === 'prune' ? withExpired : current());
    expect(body.aliases).toEqual(ALIASES);
    expect(body.v).toBe(5);
    expect(() => assertPolicyBody(body)).not.toThrow();
  });

  it('the lowest version rule: removing the last alias use does not drop the table (only the alias editor does)', () => {
    const edit = nextPolicyBody(current({ defaults: [exact('<@sbx> list')], peers: {} }), ctx, { kind: 'remove', index: 1 });
    expect(edit.changed && edit.body.aliases).toEqual(ALIASES);
  });
});

describe('allow of entries that use aliases', () => {
  it('an allow in alias form of a line already allowed spelled out is "already allowed" (the duplicate is judged on the expansion)', () => {
    const c = current({ defaults: [exact('/usr/bin/sbx list')], peers: {} });
    expect(nextPolicyBody(c, ctx, { kind: 'allow', entry: exact('<@sbx> list') })).toEqual({ changed: false, reason: 'already-allowed' });
  });

  it('an allow with an alias that the policy does not define is refused, nothing built', () => {
    expect(() => nextPolicyBody(current(), ctx, { kind: 'allow', entry: exact('<@nope> list') })).toThrow(/unknown command alias <@nope>/);
    expect(() => nextPolicyBody(undefined, ctx, { kind: 'allow', entry: exact('<@sbx> list') })).toThrow(/unknown command alias <@sbx>/);
  });

  it('a block makes an alias entry refused whichever spelling the block uses', () => {
    const deny: DenyEntry[] = [{ shell: 'sh', command: '/usr/bin/sbx rm' }];
    const c = current({ deny });
    expect(() => nextPolicyBody(c, ctx, { kind: 'allow', entry: exact('<@sbx> rm') })).toThrow(/blocked/);
    const c2 = current({ deny: [{ shell: 'sh', command: '<@sbx> rm' }] });
    expect(() => nextPolicyBody(c2, ctx, { kind: 'allow', entry: exact('/usr/bin/sbx rm') })).toThrow(/blocked/);
  });

  it('a block in alias form is refused when the alias is not defined', () => {
    expect(() => nextDenyBody(current(), ctx, { kind: 'block', entry: { shell: 'sh', command: '<@nope> rm' } })).toThrow(/unknown command alias <@nope>/);
    const ok = nextDenyBody(current(), ctx, { kind: 'block', entry: { shell: 'sh', command: '<@sbx> rm' } });
    expect(ok.changed).toBe(true);
  });
});

describe('unallowableCommand with aliases', () => {
  it('a request in alias form is judged on its expansion', () => {
    expect(unallowableCommand('sh', '<@sbx> list', ALIASES)).toBeUndefined();
    expect(unallowableCommand('sh', '<@flow> show x', ALIASES)).toBeUndefined();
  });
});

describe('nextCommandAliasBody: set and remove', () => {
  it('adds an alias to a body without any: version 5, widens nothing, "no entry uses it"', () => {
    const plain: PolicyBody = { ...current(), v: 1, defaults: [exact('uptime')], peers: {} };
    delete (plain as { aliases?: unknown }).aliases;
    const edit = nextCommandAliasBody(plain, ctx, { kind: 'set', name: 'sbx', text: '/usr/bin/sbx' });
    expect(edit.changed).toBe(true);
    if (!edit.changed) {
      return;
    }
    expect(edit.body.v).toBe(5);
    expect(edit.body.aliases).toEqual([{ name: 'sbx', text: '/usr/bin/sbx' }]);
    expect(edit.body.version).toBe(5);
    expect(edit.body.baseVersion).toBe(4);
    expect(edit.uses).toEqual([]);
    expect(edit.widens).toBe(false);
    expect(edit.before).toBeUndefined();
    expect(() => assertPolicyBody(edit.body)).not.toThrow();
  });

  it('keeps the table sorted when a name is added', () => {
    const edit = nextCommandAliasBody(current(), ctx, { kind: 'set', name: 'abc', text: '/usr/bin/abc' });
    expect(edit.changed && edit.body.aliases?.map((a) => a.name)).toEqual(['abc', 'flow', 'sbx']);
  });

  it('changing an alias that entries use widens, and lists EVERY use with its expansion before and after (default list, own list, deny list)', () => {
    const c = current({ deny: [{ shell: 'sh', command: '<@sbx> rm' }], defaults: [exact('<@sbx> list'), typed('<@flow> show <id:name>'), exact('uptime'), exact('<@sbx> stop')] });
    const edit = nextCommandAliasBody(c, ctx, { kind: 'set', name: 'sbx', text: '/opt/new/sbx --flag' });
    expect(edit.changed).toBe(true);
    if (!edit.changed) {
      return;
    }
    expect(edit.widens).toBe(true);
    expect(edit.before).toBe('/usr/bin/sbx');
    expect(edit.after).toBe('/opt/new/sbx --flag');
    expect(edit.uses).toEqual([
      { list: 'defaults', index: 1, shell: 'sh', typed: false, text: '<@sbx> list', before: '/usr/bin/sbx list', after: '/opt/new/sbx --flag list' },
      { list: 'defaults', index: 4, shell: 'sh', typed: false, text: '<@sbx> stop', before: '/usr/bin/sbx stop', after: '/opt/new/sbx --flag stop' },
      { list: PEER, index: 1, shell: 'sh', typed: false, text: '<@sbx> ps', before: '/usr/bin/sbx ps', after: '/opt/new/sbx --flag ps' },
      { list: 'deny', index: 1, shell: 'sh', typed: false, text: '<@sbx> rm', before: '/usr/bin/sbx rm', after: '/opt/new/sbx --flag rm' },
    ]);
    expect(edit.body.aliases).toEqual([ALIASES[0], { name: 'sbx', text: '/opt/new/sbx --flag' }]);
  });

  it('an alias change that makes an entry unparsable (quote in a typed entry) is refused, naming the entry and the alias', () => {
    expect(() => nextCommandAliasBody(current(), ctx, { kind: 'set', name: 'flow', text: "/usr/bin/flow --x='a b'" })).toThrow(/<@flow>.*Nothing was signed|Nothing was signed.*<@flow>/s);
  });

  it('the same text again is "unchanged"', () => {
    expect(nextCommandAliasBody(current(), ctx, { kind: 'set', name: 'sbx', text: '/usr/bin/sbx' })).toEqual({ changed: false, reason: 'unchanged' });
  });

  it('refuses a bad name or text with the cause', () => {
    expect(() => nextCommandAliasBody(current(), ctx, { kind: 'set', name: 'Bad', text: 'x' })).toThrow(/name/);
    expect(() => nextCommandAliasBody(current(), ctx, { kind: 'set', name: 'ok', text: 'a <@sbx>' })).toThrow(/<@/);
    expect(() => nextCommandAliasBody(current(), ctx, { kind: 'set', name: 'ok', text: '' })).toThrow(/empty/);
  });

  it('refuses the 33rd alias', () => {
    const many: CommandAlias[] = Array.from({ length: 32 }, (_, i) => ({ name: `a${String(i).padStart(2, '0')}`, text: 'x' }));
    const c = current({ aliases: many, defaults: [], peers: {} });
    expect(() => nextCommandAliasBody(c, ctx, { kind: 'set', name: 'zz', text: 'x' })).toThrow(/32/);
  });

  it('removes an unused alias (a signed restriction) and drops back to the lowest version with the last one', () => {
    const c = current({ defaults: [exact('uptime')], peers: {} });
    const one = nextCommandAliasBody(c, ctx, { kind: 'remove', name: 'flow' });
    expect(one.changed && one.body.aliases).toEqual([ALIASES[1]]);
    expect(one.changed && one.widens).toBe(false);
    const both = nextCommandAliasBody({ ...c, aliases: [ALIASES[1] as CommandAlias] }, ctx, { kind: 'remove', name: 'sbx' });
    expect(both.changed && both.body.aliases).toBeUndefined();
    expect(both.changed && both.body.v).toBe(1);
  });

  it('refuses to remove an alias that is used, naming every entry (no cascade)', () => {
    const edit = nextCommandAliasBody(current(), ctx, { kind: 'remove', name: 'sbx' });
    expect(edit.changed).toBe(false);
    if (edit.changed || edit.reason !== 'in-use') {
      throw new Error('expected in-use');
    }
    expect(edit.uses.map((u) => [u.list, u.index, u.text])).toEqual([
      ['defaults', 1, '<@sbx> list'],
      [PEER, 1, '<@sbx> ps'],
    ]);
  });

  it('removing a name that is not defined says so', () => {
    expect(nextCommandAliasBody(current(), ctx, { kind: 'remove', name: 'nope' })).toEqual({ changed: false, reason: 'not-defined' });
  });
});

// D-alias-order (user constraint): an entry that uses an alias is NEVER allowed BEFORE its alias. After it (the alias is in the signed table) or at the same time (the same signed
// body) only. Enforced where a body is built AND where it is read (signing, applying a received body), so no path can sign or install the entry first.
describe('an entry never comes before its alias', () => {
  const FLOW_DEF: CommandAlias = { name: 'flow', text: FLOW };
  const base = (over: Partial<PolicyBody> = {}): PolicyBody => current({ defaults: [exact('uptime')], peers: {}, aliases: [{ name: 'sbx', text: '/usr/bin/sbx' }], ...over });

  it('single allow: command before alias refused, after the alias ok', () => {
    expect(() => nextPolicyBody(base(), ctx, { kind: 'allow', entry: exact('<@flow> status') })).toThrow(/unknown command alias <@flow>.*cmd-alias set/s);
    const withAlias = base({ aliases: [FLOW_DEF, { name: 'sbx', text: '/usr/bin/sbx' }] });
    expect(nextPolicyBody(withAlias, ctx, { kind: 'allow', entry: exact('<@flow> status') }).changed).toBe(true);
  });

  it('batch: command before alias refused (no definition given), at the same time in ONE body ok, after the alias ok', () => {
    expect(() => nextPolicyBodyMany(base(), ctx, [exact('<@flow> status')])).toThrow(/unknown command alias <@flow>/);
    expect(() => nextPolicyBodyMany(base(), ctx, [exact('<@flow> status')], [{ name: 'sbx', text: '/usr/bin/sbx' }])).toThrow(/unknown command alias <@flow>/);
    const same = nextPolicyBodyMany(base(), ctx, [exact('<@flow> status')], [FLOW_DEF]);
    if (!same.changed) {
      throw new Error('expected a change');
    }
    expect(same.body.aliases?.map((a) => a.name)).toEqual(['flow', 'sbx']);
    expect(same.body.defaults.map((e) => (e as { command?: string }).command)).toContain('<@flow> status');
    expect(() => assertPolicyBody(same.body)).not.toThrow();
    const after = nextPolicyBodyMany(base({ aliases: [FLOW_DEF, { name: 'sbx', text: '/usr/bin/sbx' }] }), ctx, [exact('<@flow> status')]);
    expect(after.changed).toBe(true);
  });

  it('no policy yet: an alias entry with no definition is refused, with the definition in the same body it is version 1', () => {
    expect(() => nextPolicyBodyMany(undefined, ctx, [exact('<@flow> status')])).toThrow(/unknown command alias <@flow>/);
    const first = nextPolicyBodyMany(undefined, ctx, [exact('<@flow> status')], [FLOW_DEF]);
    expect(first.changed && first.body.version).toBe(1);
  });

  it('a body that holds the entry without its alias is refused when signed and when read (a received body is never installed)', () => {
    const bad = base({ defaults: [exact('<@flow> status')] });
    expect(() => assertPolicyBody(bad)).toThrow(/<@flow>.*never comes before its alias/s);
    expect(() => signPolicy(bad, generateSigningKeyPair().privateKeyPkcs8)).toThrow(/<@flow>/);
  });

  it('a received signed body that holds the entry without its alias is refused by applyPolicy, nothing installed', () => {
    const pair = generateSigningKeyPair();
    const bad = { body: { ...base({ defaults: [exact('<@flow> status')], adminKeyId: keyId(pair.publicKey), target: TARGET, version: 1, baseVersion: 0, notBefore: NOW - 10, notAfter: NOW + 1000 }) }, signature: 'AAAA' };
    const r = applyPolicy({ version: 0, highestSeen: 0 }, bad as never, { adminPublicKey: pair.publicKey, now: NOW, targetUuid: TARGET });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.reason).toBe('malformed');
    expect(r.ok === false && r.message).toMatch(/<@flow>/);
  });

  it('removing an alias while an entry uses it is refused (no cascade); once unused it is removed', () => {
    const edit = nextCommandAliasBody(current(), ctx, { kind: 'remove', name: 'flow' });
    expect(edit.changed === false && edit.reason).toBe('in-use');
    const free = nextCommandAliasBody(base({ aliases: [FLOW_DEF, { name: 'sbx', text: '/usr/bin/sbx' }] }), ctx, { kind: 'remove', name: 'flow' });
    expect(free.changed).toBe(true);
  });
});
