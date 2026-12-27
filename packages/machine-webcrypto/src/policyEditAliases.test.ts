import {
  commandAliasUses as coreUses,
  entryFromText as coreEntryFromText,
  nextCommandAliasBody as coreAliasBody,
  nextPolicyBody as coreNext,
  nextPolicyBodyMany as coreMany,
  nextPolicyBodyPruneExpired as corePrune,
  nextPolicyBodyRemoveMany as coreRemoveMany,
  nextPolicyBodyRenewMany as coreRenewMany,
  keyId as coreKeyId,
  type CommandAlias,
  type CommandAliasChange,
  type DenyEntry,
  type PolicyBody,
  type PolicyChange,
  type PolicyEntry,
} from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, prng, uuid } from '../test-support/kit.js';
import { assertPolicyBody } from './documents.js';
import { commandAliasUses, entryFromText, nextCommandAliasBody, nextPolicyBody, nextPolicyBodyMany, nextPolicyBodyPruneExpired, nextPolicyBodyRemoveMany, nextPolicyBodyRenewMany } from './policyEdit.js';

// Command aliases <@name> (decision 183): the browser editor must build the SAME body as machine-core, with the aliases carried through every constructor.

const NOW = 1_800_000_000;
const TARGET = uuid();
const PEER = uuid();
const KEY_ID = coreKeyId(newPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY_ID, now: NOW };

const FLOW = '/home/me/.nvm/bin/node /home/me/.nvm/bin/flow';
const ALIASES: CommandAlias[] = [
  { name: 'flow', text: FLOW },
  { name: 'sbx', text: '/usr/bin/sbx' },
];

const exact = (shell: PolicyEntry['shell'], command: string, limits?: PolicyEntry['limits']): PolicyEntry => ({ shell, command, ...(limits ? { limits } : {}) });
const T = (text: string, limits?: PolicyEntry['limits'], shell: PolicyEntry['shell'] = 'sh'): PolicyEntry => coreEntryFromText(text, shell, limits, ALIASES);

function policy(defaults: PolicyEntry[], peers: Record<string, PolicyEntry[]> = {}, over: Partial<PolicyBody> = {}): PolicyBody {
  return { v: 5, target: TARGET, version: 4, baseVersion: 3, adminKeyId: KEY_ID, issuedAt: NOW - 100, notBefore: NOW - 100, notAfter: NOW + 1000, defaults, peers, aliases: ALIASES, ...over };
}

const outcome = (run: () => unknown): unknown => {
  try {
    return run();
  } catch (e) {
    return { threw: (e as Error).message };
  }
};

describe('policy editor with command aliases: same body as machine-core, aliases carried', () => {
  const withDeny = policy([exact('sh', '<@sbx> list')], {}, { deny: [{ shell: 'sh', command: '<@sbx> rm' }] });
  const cases: Array<[string, PolicyBody | undefined, PolicyChange]> = [
    ['allow of an alias-form exact entry', policy([exact('sh', 'uptime')]), { kind: 'allow', entry: exact('sh', '<@sbx> list') }],
    ['allow of an alias-form typed entry', policy([exact('sh', 'uptime')]), { kind: 'allow', entry: T('<@flow> show <id:name>') }],
    ['allow of the spelled-out twin of an alias entry (a duplicate)', policy([exact('sh', '<@sbx> list')]), { kind: 'allow', entry: exact('sh', '/usr/bin/sbx list') }],
    ['allow of the alias twin of a spelled-out entry (a duplicate)', policy([exact('sh', '/usr/bin/sbx list')]), { kind: 'allow', entry: exact('sh', '<@sbx> list') }],
    ['allow of a typed twin in alias form', policy([T(`${FLOW} show <id:name>`)]), { kind: 'allow', entry: T('<@flow> show <x:name>') }],
    ['allow of an alias entry with limits', policy([exact('sh', 'uptime')]), { kind: 'allow', entry: exact('sh', '<@sbx> list', { maxCalls: 3 }) }],
    ['allow for a peer without a list (seeding)', policy([exact('sh', '<@sbx> list'), exact('sh', 'x', { maxCalls: 1 })]), { kind: 'allow', peer: PEER, entry: exact('sh', '<@sbx> ps') }],
    ['allow of an undefined alias', policy([exact('sh', 'uptime')]), { kind: 'allow', entry: exact('sh', '<@nope> list') }],
    ['allow of an alias entry on a policy without aliases', policy([exact('sh', 'uptime')], {}, { v: 1, aliases: undefined }), { kind: 'allow', entry: exact('sh', '<@sbx> list') }],
    ['allow of a glued alias', policy([exact('sh', 'uptime')]), { kind: 'allow', entry: exact('sh', 'echo a<@sbx>') }],
    ['allow blocked by a deny written with the alias', withDeny, { kind: 'allow', entry: exact('sh', '/usr/bin/sbx rm') }],
    ['allow blocked by a deny, alias form on both sides', withDeny, { kind: 'allow', entry: exact('sh', '<@sbx> rm') }],
    ['allow of a typed entry a deny reaches through an alias', policy([exact('sh', 'uptime')], {}, { deny: [{ shell: 'sh', command: '/usr/bin/sbx show abc' }] }), { kind: 'allow', entry: T('<@sbx> show <id:name>') }],
    ['allow next to a deny and aliases (both carried)', withDeny, { kind: 'allow', entry: exact('sh', '<@sbx> ps') }],
    ['renew an alias entry', policy([exact('sh', '<@sbx> list', { maxCalls: 1 })]), { kind: 'allow', renew: true, entry: exact('sh', '<@sbx> list', { maxCalls: 5 }) }],
    ['renew through the spelled-out text', policy([exact('sh', '<@sbx> list', { maxCalls: 1 })]), { kind: 'allow', renew: true, entry: exact('sh', '/usr/bin/sbx list', { maxCalls: 5 }) }],
    ['remove by the alias text', policy([exact('sh', '<@sbx> list'), exact('sh', 'uptime')]), { kind: 'remove', command: '<@sbx> list' }],
    ['remove by index', policy([exact('sh', '<@sbx> list'), T('<@flow> show <id:name>')]), { kind: 'remove', index: 2 }],
    ['remove by the spelled-out text (not the same signed text)', policy([exact('sh', '<@sbx> list')]), { kind: 'remove', command: '/usr/bin/sbx list' }],
    ['remove the last user of the aliases (aliases stay, v5 stays)', policy([exact('sh', '<@sbx> list')]), { kind: 'remove', index: 1 }],
    ['allow from nothing', undefined, { kind: 'allow', entry: exact('sh', 'uptime') }],
  ];

  it.each(cases)('%s', (_name, current, change) => {
    const web = outcome(() => nextPolicyBody(current, ctx, change));
    expect(web).toEqual(outcome(() => coreNext(current, ctx, change)));
  });

  it('the aliases and the deny list survive an allow, a removal and a renewal: version 5, the very same table', () => {
    const current = withDeny;
    const allowed = nextPolicyBody(current, ctx, { kind: 'allow', entry: exact('sh', '<@sbx> ps') });
    expect(allowed.changed && allowed.body.aliases).toEqual(ALIASES);
    expect(allowed.changed && allowed.body.deny).toEqual(current.deny);
    expect(allowed.changed && allowed.body.v).toBe(5);
    if (allowed.changed) {
      expect(() => assertPolicyBody(allowed.body)).not.toThrow();
    }
    const removed = nextPolicyBody(current, ctx, { kind: 'remove', index: 1 });
    expect(removed.changed && removed.body.aliases).toEqual(ALIASES);
    expect(removed.changed && removed.body.v).toBe(5);
    // the table is an independent copy
    if (allowed.changed) {
      expect(allowed.body.aliases).not.toBe(current.aliases);
    }
  });

  it('a policy with aliases stays v5 after every constructor (batch, remove many, renew many, prune) and equals machine-core', () => {
    const current = policy([exact('sh', '<@sbx> a', { maxCalls: 2 }), exact('sh', '<@sbx> b', { expiresAt: NOW - 5 }), T('<@flow> show <id:name>'), exact('sh', 'plain')], { [PEER]: [exact('sh', '<@sbx> p')] });
    const refs = [{ index: 1, shell: 'sh' as const, text: '<@sbx> a' }, { index: 1, shell: 'sh' as const, text: '<@sbx> p', peer: PEER }];
    const many = [exact('sh', '<@sbx> c'), T('<@flow> logs <j:name>')];
    const web = [
      outcome(() => nextPolicyBodyMany(current, ctx, many)),
      outcome(() => nextPolicyBodyRemoveMany(current, ctx, refs)),
      outcome(() => nextPolicyBodyRenewMany(current, ctx, refs, { maxCalls: 9 })),
      outcome(() => nextPolicyBodyPruneExpired(current, ctx)),
    ];
    const core = [
      outcome(() => coreMany(current, ctx, many)),
      outcome(() => coreRemoveMany(current, ctx, refs)),
      outcome(() => coreRenewMany(current, ctx, refs, { maxCalls: 9 })),
      outcome(() => corePrune(current, ctx)),
    ];
    expect(web).toEqual(core);
    for (const result of web as Array<{ changed?: boolean; body?: PolicyBody }>) {
      expect(result.body).toBeDefined();
      expect(result.body?.v).toBe(5);
      expect(result.body?.aliases).toEqual(ALIASES);
      expect(() => assertPolicyBody(result.body)).not.toThrow();
    }
  });

  it('entryFromText with a table answers like machine-core, keeps the alias form and names the alias in a refusal', () => {
    const texts: Array<[string, string]> = [
      ['<@sbx> list', 'sh'],
      ['<@flow> show <id:name>', 'sh'],
      ['<@nope> list', 'sh'],
      ['echo a<@sbx>', 'sh'],
      ['<@sbx:int> list', 'sh'],
      ['uptime', 'sh'],
    ];
    for (const [text, shell] of texts) {
      const web = outcome(() => entryFromText(text, shell as PolicyEntry['shell'], undefined, ALIASES));
      expect(web).toEqual(outcome(() => coreEntryFromText(text, shell as PolicyEntry['shell'], undefined, ALIASES)));
    }
    expect(entryFromText('<@flow> show <id:name>', 'sh', undefined, ALIASES)).toEqual({ shell: 'sh', template: '<@flow> show <id:name>' });
    expect(entryFromText('<@sbx> list', 'sh', undefined, ALIASES)).toEqual({ shell: 'sh', command: '<@sbx> list' });
    // a quoted alias text cannot be used in a typed entry: refused, the message names the alias
    const quoted: CommandAlias[] = [{ name: 'q', text: "/usr/bin/sbx --x='a b'" }];
    expect(JSON.stringify(outcome(() => entryFromText('<@q> show <id:name>', 'sh', undefined, quoted)))).toContain('<@q>');
  });

  it('agrees with machine-core on 300 seeded random edits over policies that hold aliases (alias forms, spelled-out twins, deny, removals, renewals)', () => {
    const rand = prng(183);
    const pick = <U,>(list: readonly U[]): U => list[Math.floor(rand() * list.length)] as U;
    const texts = ['<@sbx> list', '/usr/bin/sbx list', '<@sbx> ps', '<@flow> show <id:name>', `${FLOW} show <x:name>`, '<@flow> logs <j:name>', 'uptime', '<@nope> x', 'echo a<@sbx>'];
    const limitsPool: Array<PolicyEntry['limits']> = [undefined, undefined, { maxCalls: 2 }, { expiresAt: NOW + 100 }];
    const make = (): PolicyEntry => {
      try {
        return coreEntryFromText(pick(texts), pick(['sh', 'bash'] as const), pick(limitsPool), ALIASES);
      } catch {
        return exact('sh', 'uptime');
      }
    };
    const denyPool: DenyEntry[] = [{ shell: 'sh', command: '<@sbx> rm' }, { shell: 'sh', command: '/usr/bin/sbx ps' }];
    for (let i = 0; i < 300; i++) {
      const list = (): PolicyEntry[] => {
        const out: PolicyEntry[] = [];
        for (let n = Math.floor(rand() * 5); n > 0; n--) {
          const e = make();
          if (!out.some((x) => x.shell === e.shell && (x.command ?? x.template) === (e.command ?? e.template))) {
            out.push(e);
          }
        }
        return out;
      };
      const current: PolicyBody | undefined = rand() < 0.1 ? undefined : policy(list(), rand() < 0.4 ? { [PEER]: list() } : {}, rand() < 0.4 ? { deny: [pick(denyPool)] } : {});
      const forPeer = rand() < 0.3 ? { peer: PEER } : {};
      const change: PolicyChange =
        rand() < 0.55
          ? { kind: 'allow', entry: make(), ...(rand() < 0.2 ? { renew: true } : {}), ...forPeer }
          : rand() < 0.5
            ? { kind: 'remove', index: Math.floor(rand() * 7) - 1, ...forPeer }
            : { kind: 'remove', command: pick(texts), ...forPeer };
      const web = outcome(() => nextPolicyBody(current, ctx, change));
      expect(web, JSON.stringify({ current, change })).toEqual(outcome(() => coreNext(current, ctx, change)));
    }
  });
});

describe('alias editor (nextCommandAliasBody, commandAliasUses): same answer as machine-core', () => {
  const current = policy([exact('sh', '<@sbx> list'), T('<@flow> show <id:name>')], { [PEER]: [exact('sh', '<@sbx> p')] }, { deny: [{ shell: 'sh', command: '<@sbx> rm' }] });
  const changes: Array<[string, PolicyBody | undefined, CommandAliasChange]> = [
    ['retarget a used alias', current, { kind: 'set', name: 'sbx', text: '/opt/sbx2' }],
    ['same text again', current, { kind: 'set', name: 'sbx', text: '/usr/bin/sbx' }],
    ['a new unused alias', current, { kind: 'set', name: 'zed', text: '/usr/bin/zed' }],
    ['the first alias of a policy without any', policy([exact('sh', 'uptime')], {}, { v: 1, aliases: undefined }), { kind: 'set', name: 'sbx', text: '/usr/bin/sbx' }],
    ['the first alias with no policy at all', undefined, { kind: 'set', name: 'sbx', text: '/usr/bin/sbx' }],
    ['remove a used alias', current, { kind: 'remove', name: 'sbx' }],
    ['remove an unused alias', policy([exact('sh', 'uptime')]), { kind: 'remove', name: 'flow' }],
    ['remove the last alias (back to a lower version)', policy([exact('sh', 'uptime')], {}, { aliases: [{ name: 'sbx', text: '/usr/bin/sbx' }] }), { kind: 'remove', name: 'sbx' }],
    ['remove an alias that is not defined', current, { kind: 'remove', name: 'nope' }],
    ['a name that is refused', current, { kind: 'set', name: 'Bad', text: 'x' }],
    ['a text that is refused', current, { kind: 'set', name: 'ok', text: 'a <@sbx>' }],
    ['a program path with a space (never matches)', current, { kind: 'set', name: 'flow', text: 'C:/Program Files/nodejs/node.exe C:/x/queue.js' }],
    ['a program path with a tilde', current, { kind: 'set', name: 'flow', text: 'C:/PROGRA~1/nodejs/node.exe C:/x/queue.js' }],
    ['a text that breaks a typed entry', current, { kind: 'set', name: 'flow', text: "/usr/bin/flow --x='a b'" }],
  ];
  it.each(changes)('%s', (_name, from, change) => {
    expect(outcome(() => nextCommandAliasBody(from, ctx, change))).toEqual(outcome(() => coreAliasBody(from, ctx, change)));
  });

  it('a retarget of a used alias lists every use, deny included, flagged as widening, and the body is valid', () => {
    const edit = nextCommandAliasBody(current, ctx, { kind: 'set', name: 'sbx', text: '/opt/sbx2' });
    expect(edit.changed).toBe(true);
    if (!edit.changed) {
      return;
    }
    expect(edit.widens).toBe(true);
    expect(edit.uses.map((u) => `${u.list === PEER ? 'peer' : u.list}#${u.index}`)).toEqual(['defaults#1', 'peer#1', 'deny#1']);
    expect(edit.uses[0]).toMatchObject({ before: '/usr/bin/sbx list', after: '/opt/sbx2 list' });
    expect(() => assertPolicyBody(edit.body)).not.toThrow();
    expect(edit.body.deny).toEqual(current.deny);
    expect(commandAliasUses(current, 'sbx', current.aliases as CommandAlias[])).toEqual(coreUses(current, 'sbx', current.aliases as CommandAlias[]));
  });
});
