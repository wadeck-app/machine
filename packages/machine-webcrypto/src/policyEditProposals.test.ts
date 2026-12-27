import { entryFromText as coreEntryFromText, nextPolicyBodyMany as coreMany, keyId as coreKeyId, type CommandAlias, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, uuid } from '../test-support/kit.js';
import { assertPolicyBody } from './documents.js';
import { entryFromText, nextPolicyBodyMany } from './policyEdit.js';

// #388: the page signs the definitions that the ticked entries use in the SAME body as machine-core would: same table, same version, same refusals.

const NOW = 1_800_000_000;
const TARGET = uuid();
const KEY_ID = coreKeyId(newPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY_ID, now: NOW };
const FLOW = '/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow';
const BOTH: CommandAlias[] = [
  { name: 'flow', text: FLOW },
  { name: 'sbx', text: '/usr/bin/sbx' },
];
const policy = (defaults: PolicyEntry[] = [], over: Partial<PolicyBody> = {}): PolicyBody => ({ v: 1, target: TARGET, version: 3, baseVersion: 2, adminKeyId: KEY_ID, issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 1000, defaults, peers: {}, ...over });
const sorted = (t: readonly CommandAlias[]): CommandAlias[] => [...t].sort((a, b) => (a.name < b.name ? -1 : 1));

describe('nextPolicyBodyMany with definitions to add: the page builds what machine-core builds', () => {
  const cases: Array<[string, PolicyBody | undefined, string[], CommandAlias[]]> = [
    ['no policy yet', undefined, ['<@flow> status'], [BOTH[0] as CommandAlias]],
    ['an existing policy', policy([{ shell: 'sh', command: 'uptime' }]), ['<@flow> status', '<@sbx> list'], BOTH],
    ['an existing table', policy([], { v: 5, aliases: [{ name: 'ps', text: '/bin/ps' }] }), ['<@flow> status', '<@ps> aux'], [BOTH[0] as CommandAlias]],
    ['the same text again (no-op)', policy([], { v: 5, aliases: [BOTH[0] as CommandAlias] }), ['<@flow> status'], [BOTH[0] as CommandAlias]],
    // D-alias-as-entry-row: a ticked definition is explicit input, signed with no entry at all, or with entries that are all allowed already.
    ['definitions alone, no entry', policy([{ shell: 'sh', command: 'uptime' }]), [], BOTH],
    ['definitions alone, no policy yet', undefined, [], [BOTH[1] as CommandAlias]],
    ['an entry already allowed and a new definition', policy([{ shell: 'sh', command: 'uptime' }]), ['uptime'], [BOTH[1] as CommandAlias]],
  ];
  it.each(cases)('%s', (_name, current, texts, add) => {
    const table = sorted([...(current?.aliases ?? []), ...add.filter((a) => !(current?.aliases ?? []).some((c) => c.name === a.name)), ...(texts.some((t) => t.includes('<@ps>')) ? [] : [])]);
    const web = nextPolicyBodyMany(current, ctx, texts.map((t) => entryFromText(t, 'sh', undefined, table)), add);
    const core = coreMany(current, ctx, texts.map((t) => coreEntryFromText(t, 'sh', undefined, table)), add);
    expect(web).toEqual(core);
    if (!web.changed) {
      throw new Error('expected a change');
    }
    expect(web.body.v).toBe(5);
    expect(() => assertPolicyBody(web.body)).not.toThrow();
  });

  it('refuses a definition with another text than the table, like machine-core', () => {
    const current = policy([], { v: 5, aliases: [{ name: 'flow', text: '/other/flow' }] });
    const run = (f: () => unknown): string => {
      try {
        f();
      } catch (e) {
        return (e as Error).message;
      }
      throw new Error('expected a refusal');
    };
    const web = run(() => nextPolicyBodyMany(current, ctx, [entryFromText('<@flow> status', 'sh', undefined, current.aliases)], [BOTH[0] as CommandAlias]));
    const core = run(() => coreMany(current, ctx, [coreEntryFromText('<@flow> status', 'sh', undefined, current.aliases)], [BOTH[0] as CommandAlias]));
    expect(web).toBe(core);
    expect(web).toContain('machine admin cmd-alias set');
    expect(web).toContain('Nothing was signed');
  });

  it('refuses more than 32 aliases after the merge, like machine-core', () => {
    const many = Array.from({ length: 32 }, (_, i) => ({ name: `a${String(i).padStart(2, '0')}`, text: 'x' }));
    const current = policy([], { v: 5, aliases: many });
    expect(() => nextPolicyBodyMany(current, ctx, [entryFromText('uptime', 'sh')], [BOTH[0] as CommandAlias])).toThrow(/limit is 32/);
  });

  it('without definitions: unchanged, and addedAliases is empty', () => {
    const edit = nextPolicyBodyMany(policy(), ctx, [entryFromText('uptime', 'sh')]);
    if (!edit.changed) {
      throw new Error('expected a change');
    }
    expect(edit.addedAliases).toEqual([]);
  });
});

// D-alias-order: an entry that uses an alias is never allowed BEFORE its alias (after it, or in the same signed body).
describe('the page never signs an entry before its alias', () => {
  const flow = BOTH[0] as CommandAlias;
  it('refuses the entry when no definition is in the table or in the same body, naming the alias and the fix', () => {
    expect(() => entryFromText('<@flow> status', 'sh')).toThrow(/unknown command alias <@flow>.*cmd-alias set/s);
    expect(() => nextPolicyBodyMany(policy(), ctx, [{ shell: 'sh', command: '<@flow> status' }])).toThrow(/unknown command alias <@flow>/);
  });
  it('signs it with the definition in the same body, and after the definition', () => {
    const same = nextPolicyBodyMany(policy(), ctx, [entryFromText('<@flow> status', 'sh', undefined, [flow])], [flow]);
    if (!same.changed) {
      throw new Error('expected a change');
    }
    expect(() => assertPolicyBody(same.body)).not.toThrow();
    const after = nextPolicyBodyMany(policy([], { v: 5, aliases: [flow] }), ctx, [entryFromText('<@flow> status', 'sh', undefined, [flow])]);
    expect(after.changed).toBe(true);
  });
  it('a body that holds the entry without its alias is refused when read', () => {
    expect(() => assertPolicyBody(policy([{ shell: 'sh', command: '<@flow> status' }], { v: 5, aliases: [BOTH[1] as CommandAlias] }))).toThrow(/<@flow>.*never comes before its alias/s);
  });
});
