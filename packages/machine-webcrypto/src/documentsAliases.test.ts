import { assertPolicyBody as coreAssert, POLICY_MAX_VERSION as CORE_MAX, type PolicyBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { assertPolicyBody as webAssert, POLICY_MAX_VERSION } from './documents.js';

// Command aliases <@name> (decision 183): the browser copy of assertPolicyBody must accept and refuse the SAME bodies, with the SAME message, as machine-core.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const KEY = 'a'.repeat(32);
const FLOW = '/home/me/.nvm/bin/node /home/me/.nvm/bin/flow';
const ALIASES = [
  { name: 'flow', text: FLOW },
  { name: 'sbx', text: '/usr/bin/sbx' },
];

const ID_A = 'AAAAAAAAAAAAAAAAAAAAAA';
const ID_B = 'BBBBBBBBBBBBBBBBBBBBBB';
const DIGEST = 'ab'.repeat(32);
const READS = { ids: [ID_A, ID_B], digest: DIGEST };

type Entry =Record<string, unknown>;
const exact = (command: string): Entry => ({ shell: 'sh', command });
const typed = (template: string): Entry => ({ shell: 'sh', template });

const body = (defaults: Entry[], over: Record<string, unknown> = {}): Record<string, unknown> => ({
  v: 5,
  target: TARGET,
  version: 3,
  baseVersion: 2,
  adminKeyId: KEY,
  issuedAt: NOW,
  notBefore: NOW - 60,
  notAfter: NOW + 3600,
  defaults,
  peers: {},
  aliases: ALIASES,
  ...over,
});
const without = (b: Record<string, unknown>, key: string): Record<string, unknown> => {
  const copy = { ...b };
  delete copy[key];
  return copy;
};

const outcome = (fn: () => void): string => {
  try {
    fn();
  } catch (e) {
    return `refused: ${(e as Error).message}`;
  }
  return 'accepted';
};

const CASES: Array<[string, Record<string, unknown>, number | undefined]> = [
  ['alias-form exact and typed entries', body([exact('<@sbx> list'), typed('<@flow> show <id:name>')], { peers: { [PEER]: [exact('<@sbx> ps')] } }), undefined],
  ['aliases not used', body([exact('uptime')]), undefined],
  ['aliases in a v4 body', body([exact('uptime')], { v: 4, deny: [{ shell: 'sh', command: 'reboot' }] }), undefined],
  ['aliases in a v1 body', body([exact('uptime')], { v: 1 }), undefined],
  ['v5 without aliases', without(body([exact('uptime')]), 'aliases'), undefined],
  ['v5 body read by a build up to 4', body([exact('<@sbx> list')]), 4],
  ['v5 body without the field read by a build up to 4', without(body([exact('uptime')]), 'aliases'), 4],
  ['v6 body without reads or resets', body([exact('uptime')], { v: 6 }), undefined],
  ['v6 body with reads', body([exact('uptime')], { v: 6, reads: READS }), undefined],
  ['v6 body with reads and no aliases', without(body([exact('uptime')], { v: 6, reads: READS }), 'aliases'), undefined],
  ['v6 body with resets', body([exact('uptime')], { v: 6, resets: ID_A }), undefined],
  ['v6 body with reads and resets', body([exact('uptime')], { v: 6, reads: READS, resets: ID_A }), undefined],
  ['v6 body with reads read by a build up to 5', body([exact('uptime')], { v: 6, reads: READS }), 5],
  ['v5 body with reads', body([exact('uptime')], { reads: READS }), undefined],
  ['v5 body with resets', body([exact('uptime')], { resets: ID_A }), undefined],
  ['v4 body with reads', body([exact('uptime')], { v: 4, deny: [{ shell: 'sh', command: 'reboot' }], reads: READS }), undefined],
  ['reads not an object', body([], { v: 6, reads: 'x' }), undefined],
  ['reads as a list', body([], { v: 6, reads: [] }), undefined],
  ['reads with an unknown field', body([], { v: 6, reads: { ...READS, extra: 1 } }), undefined],
  ['reads ids not a list', body([], { v: 6, reads: { ids: 'x', digest: DIGEST } }), undefined],
  ['reads ids empty', body([], { v: 6, reads: { ids: [], digest: DIGEST } }), undefined],
  ['reads ids too many', body([], { v: 6, reads: { ids: Array.from({ length: 513 }, (_, i) => `${String(i).padStart(4, '0')}${'a'.repeat(18)}`), digest: DIGEST } }), undefined],
  ['reads ids at the limit', body([], { v: 6, reads: { ids: Array.from({ length: 512 }, (_, i) => `${String(i).padStart(4, '0')}${'a'.repeat(18)}`), digest: DIGEST } }), undefined],
  ['reads id too short', body([], { v: 6, reads: { ids: ['abc'], digest: DIGEST } }), undefined],
  ['reads id not a string', body([], { v: 6, reads: { ids: [1], digest: DIGEST } }), undefined],
  ['reads ids unsorted', body([], { v: 6, reads: { ids: [ID_B, ID_A], digest: DIGEST } }), undefined],
  ['reads ids duplicated', body([], { v: 6, reads: { ids: [ID_A, ID_A], digest: DIGEST } }), undefined],
  ['reads digest missing', body([], { v: 6, reads: { ids: [ID_A] } }), undefined],
  ['reads digest uppercase', body([], { v: 6, reads: { ids: [ID_A], digest: DIGEST.toUpperCase() } }), undefined],
  ['reads digest too short', body([], { v: 6, reads: { ids: [ID_A], digest: 'ab' } }), undefined],
  ['resets not a string', body([], { v: 6, resets: 5 }), undefined],
  ['resets too short', body([], { v: 6, resets: 'abc' }), undefined],
  ['unsorted table', body([], { aliases: [ALIASES[1], ALIASES[0]] }), undefined],
  ['duplicate alias', body([], { aliases: [{ name: 'a', text: 'x' }, { name: 'a', text: 'y' }] }), undefined],
  ['bad alias name', body([], { aliases: [{ name: 'A', text: 'x' }] }), undefined],
  ['empty aliases list', body([], { aliases: [] }), undefined],
  ['aliases not a list', body([], { aliases: 'x' }), undefined],
  ['alias with an unknown field', body([], { aliases: [{ name: 'a', text: 'x', extra: 1 }] }), undefined],
  ['alias without text', body([], { aliases: [{ name: 'a' }] }), undefined],
  ['alias text with <@', body([], { aliases: [{ name: 'a', text: 'x <@b>' }] }), undefined],
  ['alias text with a placeholder shape', body([], { aliases: [{ name: 'a', text: 'x <j:name>' }] }), undefined],
  ['33 aliases', body([], { aliases: Array.from({ length: 33 }, (_, i) => ({ name: `a${String(i).padStart(2, '0')}`, text: 'x' })) }), undefined],
  ['undefined alias', body([exact('<@nope> list')]), undefined],
  ['<@ glued', body([exact('echo a<@sbx>')]), undefined],
  ['reserved parameter form', body([exact('<@sbx:int> list')]), undefined],
  ['<@ in a v1 body without aliases', { ...without(body([exact('<@sbx> list')]), 'aliases'), v: 1 }, undefined],
  ['two entries expanding to one line', body([exact('<@sbx> list'), exact('/usr/bin/sbx list')]), undefined],
  ['two typed entries expanding to one template', body([typed('<@flow> show <id:name>'), typed(`${FLOW} show <x:name>`)]), undefined],
  ['typed entry over a quoted alias', body([typed('<@q> show <id:name>')], { aliases: [{ name: 'q', text: "/usr/bin/sbx --x='a b'" }] }), undefined],
  ['exact entry over a quoted alias', body([exact('<@q> list')], { aliases: [{ name: 'q', text: "/usr/bin/sbx --x='a b'" }] }), undefined],
  ['placeholder shape spanning the join', body([exact('<@lt> y:z>')], { aliases: [{ name: 'lt', text: 'echo <b' }] }), undefined],
  ['expanded entry too long', body([exact(`<@big> ${'y'.repeat(1700)}`)], { aliases: [{ name: 'big', text: 'x'.repeat(400) }] }), undefined],
  ['nine uses', body([exact(Array.from({ length: 9 }, () => '<@sbx>').join(' '))]), undefined],
  ['deny with an alias', body([exact('uptime')], { deny: [{ shell: 'sh', command: '<@sbx> rm' }] }), undefined],
  ['deny with an undefined alias', body([exact('uptime')], { deny: [{ shell: 'sh', command: '<@nope> rm' }] }), undefined],
  ['deny duplicate after expansion', body([exact('uptime')], { deny: [{ shell: 'sh', command: '<@sbx> rm' }, { shell: 'sh', command: '/usr/bin/sbx rm' }] }), undefined],
  ['deny absent in v5 (allowed)', body([exact('uptime')]), undefined],
  ['v4 without deny', body([exact('uptime')], { v: 4 }), undefined],
  ['plain v1', without(body([exact('uptime')], { v: 1 }), 'aliases'), undefined],
  ['plain v3 with an unknown field', { ...without(body([exact('uptime')], { v: 3 }), 'aliases'), extra: 1 }, undefined],
];

describe('assertPolicyBody of the browser equals the one of machine-core on command aliases', () => {
  it('reads up to the same body version', () => {
    expect(POLICY_MAX_VERSION).toBe(6);
    expect(POLICY_MAX_VERSION).toBe(CORE_MAX);
  });

  it.each(CASES)('%s: same decision, same message', (_name, value, readsUpTo) => {
    const options = readsUpTo === undefined ? {} : { readsUpTo };
    const core = outcome(() => coreAssert(value as unknown as PolicyBody, options));
    expect(outcome(() => webAssert(value, options))).toBe(core);
  });

  it('the set holds both accepted and refused bodies (the comparison is not vacuous)', () => {
    const results = CASES.map(([, value, readsUpTo]) => outcome(() => coreAssert(value, readsUpTo === undefined ? {} : { readsUpTo })));
    expect(results.filter((r) => r === 'accepted').length).toBeGreaterThan(5);
    expect(results.filter((r) => r !== 'accepted').length).toBeGreaterThan(20);
  });
});
