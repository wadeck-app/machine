import { describe, expect, it } from 'vitest';
import { nextPolicyBody } from '@wadeck-app/machine-webcrypto';
import { assertChange, entryOf } from './allowFlow.js';

// The Allow of the Requests page with command aliases (command-aliases.md): the entry keeps the alias form and the signed body keeps the aliases.

const T = '11111111-1111-4111-8111-111111111111';
const base = {
  v: 5 as const, target: T, version: 3, baseVersion: 2, adminKeyId: 'k1', issuedAt: 1_800_000_000, notBefore: 1_800_000_000, notAfter: 1_800_000_000 + 86_400,
  defaults: [{ shell: 'sh' as const, command: 'uptime' }], peers: {}, aliases: [{ name: 'say', text: 'echo hello' }],
};
const ctx = { target: T, adminKeyId: 'k1', now: 1_800_000_100 };

describe('allow flow with command aliases', () => {
  it('a command in alias form passes the checks without a key and is written as typed, in alias form', () => {
    expect(() => assertChange('sh', '<@say> world')).not.toThrow();
    expect(entryOf('sh', '<@say> world', undefined, undefined)).toEqual({ shell: 'sh', command: '<@say> world' });
  });
  it('the next body keeps the aliases and adds the entry in alias form', () => {
    const edit = nextPolicyBody(base as never, ctx, { kind: 'allow', entry: entryOf('sh', '<@say> world', undefined, undefined) });
    expect(edit.changed).toBe(true);
    expect((edit as { body: { aliases?: unknown } }).body.aliases).toEqual(base.aliases);
    expect(JSON.stringify((edit as { body: { defaults: unknown } }).body.defaults)).toContain('<@say> world');
  });
  it('an alias that the policy does not define is refused loudly: nothing is signed', () => {
    expect(() => nextPolicyBody(base as never, ctx, { kind: 'allow', entry: entryOf('sh', '<@nope> world', undefined, undefined) })).toThrow(/nope/);
  });
});
