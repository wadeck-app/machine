import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { MAX_READ_IDS, POLICY_MAX_VERSION, assertPolicyBody, policyBodyVersion, type PolicyBody } from './policy.js';
import { checkPolicySize } from './policyBudget.js';

// Body version 6 (policy-deltas-candidate.md 2.3): it exists only for `reads` and `resets`, and an older reader refuses it by name.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const KEY = keyId(generateSigningKeyPair().publicKey);
const ID_A = 'AAAAAAAAAAAAAAAAAAAAAA';
const ID_B = 'BBBBBBBBBBBBBBBBBBBBBB';
const DIGEST = 'a'.repeat(64);

const body = (over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 1,
  target: TARGET,
  version: 3,
  baseVersion: 2,
  adminKeyId: KEY,
  issuedAt: NOW,
  notBefore: NOW - 60,
  notAfter: NOW + 3600,
  defaults: [{ shell: 'sh', command: 'uptime' }],
  peers: {},
  ...over,
});

describe('policy body version 6: reads and resets', () => {
  it('this build reads up to version 7 (6 is the one of reads and resets)', () => {
    expect(POLICY_MAX_VERSION).toBe(7);
  });

  it('the lowest version is 6 only when reads or resets are present', () => {
    expect(policyBodyVersion([[]], undefined, undefined, { reads: { ids: [ID_A], digest: DIGEST } })).toBe(6);
    expect(policyBodyVersion([[]], undefined, undefined, { resets: ID_A })).toBe(6);
    expect(policyBodyVersion([[]], undefined, undefined, {})).toBe(1);
    expect(policyBodyVersion([[]], [{ shell: 'sh', command: 'x' }], undefined, {})).toBe(4);
  });

  it('reads a v6 body holding reads, sorted unique ids and a sha256 digest', () => {
    expect(() => assertPolicyBody(body({ v: 6, reads: { ids: [ID_A, ID_B], digest: DIGEST } }))).not.toThrow();
  });

  it('reads a v6 body holding resets (a token is a 22 character id)', () => {
    expect(() => assertPolicyBody(body({ v: 6, resets: ID_A }))).not.toThrow();
  });

  it('refuses reads or resets in a body below version 6, naming the version', () => {
    expect(() => assertPolicyBody(body({ v: 1, reads: { ids: [ID_A], digest: DIGEST } }))).toThrow(/reads need body version 6/);
    expect(() => assertPolicyBody(body({ v: 2, resets: ID_A }))).toThrow(/resets need body version 6/);
  });

  it('refuses a v6 body that holds neither (version 6 exists only for them: write the lowest version)', () => {
    expect(() => assertPolicyBody(body({ v: 6 }))).toThrow(/version 6 body must hold reads or resets/);
  });

  it('refuses reads and resets together (a reset policy reads nothing: the store it replaces is not trusted)', () => {
    expect(() => assertPolicyBody(body({ v: 6, reads: { ids: [ID_A], digest: DIGEST }, resets: ID_B }))).toThrow(/reads and resets together/);
  });

  it('refuses empty, unsorted, duplicate, malformed and too many ids, an extra key and a bad digest', () => {
    const r = (reads: unknown) => body({ v: 6, reads: reads as never });
    expect(() => assertPolicyBody(r({ ids: [], digest: DIGEST }))).toThrow(/reads\.ids is empty/);
    expect(() => assertPolicyBody(r({ ids: [ID_B, ID_A], digest: DIGEST }))).toThrow(/sorted/);
    expect(() => assertPolicyBody(r({ ids: [ID_A, ID_A], digest: DIGEST }))).toThrow(/sorted/);
    expect(() => assertPolicyBody(r({ ids: ['short'], digest: DIGEST }))).toThrow(/22 characters/);
    expect(() => assertPolicyBody(r({ ids: [ID_A], digest: 'XYZ' }))).toThrow(/digest/);
    expect(() => assertPolicyBody(r({ ids: [ID_A], digest: DIGEST, extra: 1 }))).toThrow(/unknown field/);
    const many = Array.from({ length: MAX_READ_IDS + 1 }, (_, i) => `${String(i).padStart(22, '0')}`);
    expect(() => assertPolicyBody(r({ ids: many, digest: DIGEST }))).toThrow(new RegExp(`${MAX_READ_IDS}`));
    expect(() => assertPolicyBody(body({ v: 6, resets: 'bad token' }))).toThrow(/resets must be a 22 character token/);
  });

  it('a reader of versions 1 to 5 refuses a v6 body with the update hint (fail closed)', () => {
    // An older build checks the field names first (as for aliases at version 4): the whole document is refused either way.
    expect(() => assertPolicyBody(body({ v: 6, resets: ID_A }), { readsUpTo: 5 })).toThrow(/unknown field "resets"/);
    expect(() => assertPolicyBody(body({ v: 6, reads: { ids: [ID_A], digest: DIGEST } }), { readsUpTo: 5 })).toThrow(/unknown field "reads"/);
    const bare = body({ v: 6 });
    expect(() => assertPolicyBody(bare, { readsUpTo: 5 })).toThrow(/unsupported version 6.*machine cli update/);
  });

  it('counts the reads bytes in the sealed size (256 ids stay far below the cap)', () => {
    const ids = Array.from({ length: 256 }, (_, i) => `${String(i).padStart(22, '0')}`);
    const plain = checkPolicySize(body(), 'm');
    const withReads = checkPolicySize(body({ v: 6, reads: { ids, digest: DIGEST } }), 'm');
    expect(withReads.bytes - plain.bytes).toBeGreaterThan(256 * 22);
    expect(withReads.over).toBe(false);
  });
});
