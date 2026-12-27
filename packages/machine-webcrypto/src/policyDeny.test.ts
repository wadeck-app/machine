import {
  assertPolicyBody as coreAssert,
  signPolicy as coreSignPolicy,
  entryFromText as coreEntryFromText,
  keyId as coreKeyId,
  nextPolicyBody as coreNext,
  nextPolicyBodyMany as coreMany,
  nextPolicyBodyRemoveMany as coreRemoveMany,
  nextPolicyBodyRenewMany as coreRenewMany,
  type DenyEntry,
  type PolicyBody,
  type PolicyChange,
  type PolicyEntry,
} from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, prng, uuid, webKeyFrom } from '../test-support/kit.js';
import { assertPolicyBody as webAssert, signPolicy as webSign } from './documents.js';
import { nextPolicyBody, nextPolicyBodyMany, nextPolicyBodyRemoveMany, nextPolicyBodyRenewMany } from './policyEdit.js';

// Deny list (machine-core deny-list.md, decision 128): the browser twin reads, validates and edits a policy with a `deny` field exactly as machine-core does,
// with the same words, and every editor keeps the deny list (DL-10).

const NOW = 1_800_000_000;
const TARGET = uuid();
const PEER = uuid();
const OTHER_PEER = uuid();
const KEY_ID = coreKeyId(newPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY_ID, now: NOW };

const exact = (shell: PolicyEntry['shell'], command: string, limits?: PolicyEntry['limits']): PolicyEntry => ({ shell, command, ...(limits ? { limits } : {}) });
const typed = (shell: PolicyEntry['shell'], template: string): PolicyEntry => ({ shell, template });
const blockExact = (shell: DenyEntry['shell'], command: string, reason?: string): DenyEntry => ({ shell, command, ...(reason === undefined ? {} : { reason }) });
const blockTyped = (shell: DenyEntry['shell'], template: string, reason?: string): DenyEntry => ({ shell, template, ...(reason === undefined ? {} : { reason }) });

const body = (defaults: PolicyEntry[], deny: DenyEntry[] | undefined, over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: deny === undefined || deny.length === 0 ? 1 : 4,
  target: TARGET,
  version: 3,
  baseVersion: 2,
  adminKeyId: KEY_ID,
  issuedAt: NOW,
  notBefore: NOW - 60,
  notAfter: NOW + 3600,
  defaults,
  peers: {},
  ...(deny === undefined ? {} : { deny }),
  ...over,
});

const messageOf = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  return '';
};

describe('assertPolicyBody with a deny list: the browser says what machine-core says', () => {
  const input = { format: 'json', maxBytes: 100, chars: ['letters', 'digits', 'space', 'json'] };
  const good: Array<[string, unknown, { readsUpTo?: number } | undefined]> = [
    ['exact and typed blocks with reasons', body([exact('sh', 'uptime')], [blockExact('sh', 'rm -rf /tmp/x', 'never'), blockTyped('sh', 'kill <pid:int(1,99999)>'), blockExact('bash', 'reboot')]), undefined],
    ['fifty blocks', body([], Array.from({ length: 50 }, (_, i) => blockExact('sh', `cmd ${i}`))), undefined],
    ['a reason of 120 characters', body([], [blockExact('sh', 'reboot', 'a'.repeat(120))]), undefined],
    ['v4 with typed, input and a deny', body([typed('sh', 'ls <n:int(1,5)>'), { shell: 'sh', command: 'cat', input } as PolicyEntry], [blockExact('sh', 'reboot')]), undefined],
    ['no deny at v1', body([exact('sh', 'a')], undefined, { v: 1 }), undefined],
  ];
  const bad: Array<[string, unknown, { readsUpTo?: number } | undefined]> = [
    ['an older reader (readsUpTo 3) meets a deny', body([exact('sh', 'uptime')], [blockExact('sh', 'reboot')]), { readsUpTo: 3 }],
    ['version 5', body([], undefined, { v: 5 as never }), undefined],
    ['version 4 without deny', body([exact('sh', 'a')], undefined, { v: 4 }), undefined],
    ['51 entries', body([], Array.from({ length: 51 }, (_, i) => blockExact('sh', `cmd ${i}`))), undefined],
    ['a duplicate', body([], [blockExact('sh', 'reboot'), blockExact('sh', 'reboot', 'again')]), undefined],
    ['a duplicate typed with other labels', body([], [blockTyped('sh', 'kill <a:int(1,9)>'), blockTyped('sh', 'kill <b:int(1,9)>')]), undefined],
    ['a reason of 121 characters', body([], [blockExact('sh', 'reboot', 'a'.repeat(121))]), undefined],
    ['a non-ASCII reason', body([], [blockExact('sh', 'reboot', 'café')]), undefined],
    ['an empty reason', body([], [blockExact('sh', 'reboot', '')]), undefined],
    ['a control character in the reason', body([], [blockExact('sh', 'reboot', 'a\nb')]), undefined],
    ['a reason that is not a string', body([], [{ shell: 'sh', command: 'reboot', reason: 5 } as unknown as DenyEntry]), undefined],
    ['a reason undefined', body([], [{ shell: 'sh', command: 'reboot', reason: undefined } as unknown as DenyEntry]), undefined],
    ['limits on a block', body([], [{ shell: 'sh', command: 'reboot', limits: { maxCalls: 1 } } as unknown as DenyEntry]), undefined],
    ['input on a block', body([], [{ shell: 'sh', command: 'reboot', input } as unknown as DenyEntry]), undefined],
    ['an unknown key in a block', body([], [{ shell: 'sh', command: 'reboot', extra: 1 } as unknown as DenyEntry]), undefined],
    ['a bad shell', body([], [{ shell: 'zsh', command: 'reboot' } as unknown as DenyEntry]), undefined],
    ['command and template together', body([], [{ shell: 'sh', command: 'a', template: 'b' } as unknown as DenyEntry]), undefined],
    ['neither command nor template', body([], [{ shell: 'sh' } as unknown as DenyEntry]), undefined],
    ['an exact block with a placeholder', body([], [blockExact('sh', 'ls <n:int(1,5)>')]), undefined],
    ['an unparsable template', body([], [blockTyped('sh', 'ls <n:nope>')]), undefined],
    ['a non-ASCII command', body([], [blockExact('sh', 'café')]), undefined],
    ['a null entry', body([], [null as unknown as DenyEntry]), undefined],
    ['deny that is not a list', { ...body([], undefined), deny: {} }, undefined],
    ['an empty deny list', body([], [], { v: 4, deny: [] }), undefined],
    ['deny undefined', { ...body([], undefined), deny: undefined }, undefined],
    ['deny in a v3 body', body([exact('sh', 'a')], [blockExact('sh', 'reboot')], { v: 3 }), undefined],
    ['deny in a v1 body', body([exact('sh', 'a')], [blockExact('sh', 'reboot')], { v: 1 }), undefined],
  ];

  it.each(good)('accepts, as machine-core does: %s', (_name, value, options) => {
    expect(messageOf(() => coreAssert(value, options))).toBe('');
    expect(messageOf(() => webAssert(value, options))).toBe('');
  });

  it.each(bad)('refuses with the same words as machine-core: %s', (_name, value, options) => {
    const core = messageOf(() => coreAssert(value, options));
    expect(core).not.toBe('');
    expect(messageOf(() => webAssert(value, options))).toBe(core);
  });

  it('signs a deny body byte for byte as machine-core does (Ed25519 is deterministic)', async () => {
    const pair = newPair();
    const b = body([exact('sh', 'uptime')], [blockExact('sh', 'reboot', 'no'), blockTyped('sh', 'kill <p:int(1,9)>')], { adminKeyId: coreKeyId(pair.publicKey) });
    const web = await webSign(b, await webKeyFrom(pair));
    expect(web.signature).toBe(coreSignPolicy(b, pair.privateKeyPkcs8).signature);
    expect(web.body).toEqual(b);
  });
});

describe('the editors of the browser keep the deny list and answer as machine-core does (DL-10)', () => {
  const deny = [blockExact('sh', 'reboot', 'r'), blockTyped('bash', 'kill <p:int(1,9)>')];
  const base = (): PolicyBody =>
    body([exact('sh', 'uptime'), exact('sh', 'df', { maxCalls: 1 }), exact('sh', 'free')], deny, { peers: { [PEER]: [exact('sh', 'uptime'), exact('sh', 'ps')] } });
  type Edit = (b: PolicyBody, next: typeof coreNext, many: typeof coreMany, removeMany: typeof coreRemoveMany, renewMany: typeof coreRenewMany) => unknown;
  const edits: Array<[string, Edit]> = [
    ['allow default', (b, next) => next(b, ctx, { kind: 'allow', entry: exact('sh', 'date') })],
    ['allow typed', (b, next) => next(b, ctx, { kind: 'allow', entry: typed('sh', 'ls <n:int(1,5)>') })],
    ['allow for a peer', (b, next) => next(b, ctx, { kind: 'allow', entry: exact('sh', 'date'), peer: PEER })],
    ['allow for a peer without own list', (b, next) => next(b, ctx, { kind: 'allow', entry: exact('sh', 'date'), peer: OTHER_PEER })],
    ['renew', (b, next) => next(b, ctx, { kind: 'allow', entry: exact('sh', 'df', { maxCalls: 9 }), renew: true })],
    ['remove by command', (b, next) => next(b, ctx, { kind: 'remove', command: 'uptime', shell: 'sh' })],
    ['remove by index', (b, next) => next(b, ctx, { kind: 'remove', index: 1 })],
    ['allow many', (b, _n, many) => many(b, ctx, [exact('sh', 'date'), exact('sh', 'who')])],
    ['remove many', (b, _n, _m, removeMany) => removeMany(b, ctx, [{ index: 1, shell: 'sh', text: 'uptime' }, { index: 1, shell: 'sh', text: 'uptime', peer: PEER }])],
    ['renew many', (b, _n, _m, _r, renewMany) => renewMany(b, ctx, [{ index: 2, shell: 'sh', text: 'df' }], { maxCalls: 4 })],
    ['renew many, permanent', (b, _n, _m, _r, renewMany) => renewMany(b, ctx, [{ index: 2, shell: 'sh', text: 'df' }], undefined)],
  ];
  const bodyOf = (r: unknown): PolicyBody => (r as { body: PolicyBody }).body;

  it.each(edits)('%s keeps deny, gives a valid version 4 body and equals machine-core', (_name, edit) => {
    const before = base();
    const snapshot = JSON.stringify(before);
    const web = edit(before, nextPolicyBody as never, nextPolicyBodyMany as never, nextPolicyBodyRemoveMany as never, nextPolicyBodyRenewMany as never);
    const core = edit(base(), coreNext, coreMany, coreRemoveMany, coreRenewMany);
    expect(web).toEqual(core);
    const after = bodyOf(web);
    expect(after.deny).toEqual(deny);
    expect(after.v).toBe(4);
    expect(() => webAssert(after)).not.toThrow();
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(after.deny).not.toBe(before.deny);
  });

  it('a policy without deny stays without the field and at its lowest version', () => {
    const r = nextPolicyBody(body([exact('sh', 'uptime')], undefined), ctx, { kind: 'allow', entry: exact('sh', 'df') });
    expect(r.changed && 'deny' in r.body).toBe(false);
    expect(r.changed && r.body.v).toBe(1);
  });

  const blocked = body([exact('sh', 'uptime')], [blockExact('sh', 'reboot', 'maintenance'), blockTyped('sh', 'kill <p:int(1,10)>')]);
  const refusals: Array<[string, PolicyBody, () => unknown, () => unknown]> = [
    ['an exact allow of an exact block', blocked, () => nextPolicyBody(blocked, ctx, { kind: 'allow', entry: exact('sh', 'reboot') }), () => coreNext(blocked, ctx, { kind: 'allow', entry: exact('sh', 'reboot') })],
    ['an exact allow matched by a typed block', blocked, () => nextPolicyBody(blocked, ctx, { kind: 'allow', entry: exact('sh', 'kill 3') }), () => coreNext(blocked, ctx, { kind: 'allow', entry: exact('sh', 'kill 3') })],
    ['a typed allow whose examples hit a block', blocked, () => nextPolicyBody(blocked, ctx, { kind: 'allow', entry: typed('sh', 'kill <p:int(1,10)>') }), () => coreNext(blocked, ctx, { kind: 'allow', entry: typed('sh', 'kill <p:int(1,10)>') })],
    ['an allow for a peer', blocked, () => nextPolicyBody(blocked, ctx, { kind: 'allow', entry: exact('sh', 'reboot'), peer: PEER }), () => coreNext(blocked, ctx, { kind: 'allow', entry: exact('sh', 'reboot'), peer: PEER })],
    ['a batch allow', blocked, () => nextPolicyBodyMany(blocked, ctx, [exact('sh', 'df'), exact('sh', 'reboot')]), () => coreMany(blocked, ctx, [exact('sh', 'df'), exact('sh', 'reboot')])],
  ];
  it.each(refusals)('refuses %s with the words of machine-core', (_name, _b, web, core) => {
    const expected = messageOf(core);
    expect(expected).toMatch(/deny entry #/);
    expect(messageOf(web)).toBe(expected);
  });

  it('refuses the renewal of an entry that a block now covers, with the words of machine-core', () => {
    const b = body([exact('sh', 'reboot', { maxCalls: 1 })], [blockExact('sh', 'reboot')]);
    const refs = [{ index: 1, shell: 'sh' as const, text: 'reboot' }];
    const expected = messageOf(() => coreRenewMany(b, ctx, refs, { maxCalls: 2 }));
    expect(expected).toMatch(/deny entry #1/);
    expect(messageOf(() => nextPolicyBodyRenewMany(b, ctx, refs, { maxCalls: 2 }))).toBe(expected);
  });

  it('the same text under another shell is allowed, as in machine-core', () => {
    const r = nextPolicyBody(blocked, ctx, { kind: 'allow', entry: exact('bash', 'reboot') });
    expect(r).toEqual(coreNext(blocked, ctx, { kind: 'allow', entry: exact('bash', 'reboot') }));
    expect(r.changed).toBe(true);
  });

  it('agrees with machine-core on 300 random edits of policies that hold a deny list (result or message)', () => {
    const rand = prng(23);
    const shells = ['sh', 'bash'] as const;
    const pick = <U,>(list: readonly U[]): U => list[Math.floor(rand() * list.length)] as U;
    const texts = ['ls', 'pwd', 'x <a:int(1,5)>', 'x <a:int(1,6)>', 'y <n:name>', 'z <u:enum(p|q)>', 'x 3', 'y foo'];
    const make = (): PolicyEntry => coreEntryFromText(pick(texts), pick(shells));
    const makeDeny = (): DenyEntry => {
      const e = make();
      const reason = rand() < 0.5 ? { reason: 'because' } : {};
      return e.template !== undefined ? { shell: e.shell, template: e.template, ...reason } : { shell: e.shell, command: e.command as string, ...reason };
    };
    let compared = 0;
    let refusedByBlock = 0;
    for (let i = 0; i < 300; i++) {
      const uniq = <U extends { shell: string; command?: string; template?: string }>(make1: () => U, max: number): U[] => {
        const out: U[] = [];
        for (let n = Math.floor(rand() * max); n > 0; n--) {
          const e = make1();
          if (!out.some((x) => x.shell === e.shell && (x.command ?? x.template) === (e.command ?? e.template))) {
            out.push(e);
          }
        }
        return out;
      };
      const defaults = uniq(make, 5);
      const peers: Record<string, PolicyEntry[]> = rand() < 0.4 ? { [PEER]: uniq(make, 4) } : {};
      const denyList = rand() < 0.8 ? uniq(makeDeny, 4) : [];
      // The generator may build an inconsistent current policy: only the pairs on which machine-core reads the body are compared.
      const hasTyped = [defaults, ...Object.values(peers), denyList as PolicyEntry[]].some((l) => l.some((e) => e.template !== undefined));
      const candidate: PolicyBody = { ...body(defaults, denyList.length === 0 ? undefined : denyList, { peers, version: 1 + Math.floor(rand() * 9) }), v: denyList.length > 0 ? 4 : hasTyped ? 2 : 1 };
      candidate.baseVersion = candidate.version - 1;
      if (messageOf(() => coreAssert(candidate)) !== '') {
        continue;
      }
      const current = rand() < 0.1 ? undefined : candidate;
      const forPeer = rand() < 0.3 ? { peer: PEER } : {};
      const change: PolicyChange =
        rand() < 0.55
          ? { kind: 'allow', entry: make(), ...forPeer }
          : rand() < 0.5
            ? { kind: 'remove', index: Math.floor(rand() * 7) - 1, ...forPeer }
            : { kind: 'remove', command: pick(texts), ...(rand() < 0.5 ? { shell: pick(shells) } : {}), ...forPeer };
      const run = (f: typeof nextPolicyBody): unknown => {
        try {
          return f(current, ctx, change);
        } catch (e) {
          return { threw: (e as Error).message };
        }
      };
      const expected = run(coreNext);
      expect(run(nextPolicyBody), JSON.stringify({ current, change })).toEqual(expected);
      compared += 1;
      if (/deny entry #/.test(JSON.stringify(expected))) {
        refusedByBlock += 1;
      }
    }
    // The generator must not be vacuous: most policies are valid, and some allows hit a block.
    expect(compared).toBeGreaterThan(150);
    expect(refusedByBlock).toBeGreaterThan(3);
  });
});
