import { keyId as coreKeyId, signPolicyOp as coreSign, assertPolicyOpBody as coreAssert, buildPolicyOp as coreBuild, type PolicyOpBody as CoreBody } from '@wadeck-app/machine-core';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { newPair, pkcs8FromSeed, webKeyFrom } from '../test-support/kit.js';
import { canonicalize } from './canonical.js';
import { assertPolicyOpBody, buildPolicyOp, isWideningItem, signPolicyOp, POLICY_OP_ALLOW_VERSION, type OpItem } from './policyOp.js';

// MACH-237: the page copy of the allow-capable policy-op (format 2). Same decisions, same messages, same canonical bytes and signatures as machine-core.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const PEER = '22222222-2222-4222-8222-222222222222';
const KEY = 'a'.repeat(32);
const WRITES = { allowWrites: true } as const;

const item = (over: Record<string, unknown>): OpItem => ({ list: 'defaults', shell: 'sh', text: 'uptime', action: 'put', expanded: 'uptime', ...over }) as OpItem;
const allow = (text: string, over: Record<string, unknown> = {}): OpItem => item({ text, expanded: text, ...over });
const unblock = (text: string): OpItem => item({ text, expanded: text, list: 'deny', action: 'remove' });
const restrict = (text: string, over: Record<string, unknown> = {}): OpItem => item({ text, expanded: text, action: 'remove', ...over });
const block = (text: string): OpItem => item({ text, expanded: text, list: 'deny' });
const input = { format: 'text' as const, maxBytes: 100, chars: ['letters' as const, 'digits' as const] };

const bodyOf = (items: OpItem[], over: Record<string, unknown> = {}): Record<string, unknown> => ({
  v: items.some(isWideningItem) ? 2 : 1,
  level: 1,
  id: 'O'.repeat(22),
  target: TARGET,
  adminKeyId: KEY,
  signer: SIGNER,
  issuedAt: NOW,
  notBefore: NOW,
  notAfter: NOW + 3 * 86_400,
  items,
  ...over,
});
const outcome = (fn: () => void): string => {
  try {
    fn();
  } catch (e) {
    return `refused: ${(e as Error).message}`;
  }
  return 'accepted';
};

const CASES: Array<[string, Record<string, unknown>]> = [
  ['an allow', bodyOf([allow('uptime')])],
  ['an allow with limits', bodyOf([allow('df', { limits: { maxCalls: 3, expiresAt: NOW + 60 } })])],
  ['an allow with renewals', bodyOf([allow('df', { limits: { renewals: 2 } })])],
  ['an allow with input', bodyOf([allow('cat', { input })])],
  ['an allow on a peer list', bodyOf([allow('who', { list: `peers.${PEER}` })])],
  ['a typed allow', bodyOf([allow('ping <host:name>')])],
  ['a typed allow with an unknown type', bodyOf([allow('ping <host:hostname>')])],
  ['an unblock', bodyOf([unblock('reboot')])],
  ['everything together', bodyOf([allow('a'), unblock('b'), restrict('c', { scope: 'list' }), block('d')])],
  ['limits maxCalls 0', bodyOf([allow('a', { limits: { maxCalls: 0 } })])],
  ['limits unknown key', bodyOf([allow('a', { limits: { bogus: 1 } })])],
  ['limits undefined', bodyOf([allow('a', { limits: undefined })])],
  ['bad input', bodyOf([allow('a', { input: { nope: 1 } })])],
  ['limits on a remove', bodyOf([allow('x'), restrict('a', { limits: { maxCalls: 1 } })])],
  ['input on a block', bodyOf([allow('x'), { ...block('a'), input }])],
  ['limits on an unblock', bodyOf([{ ...unblock('a'), limits: { maxCalls: 1 } }])],
  ['scope on an allow', bodyOf([allow('a', { scope: 'all' })])],
  ['alias in an allow', bodyOf([allow('<@x> a', { expanded: 'b a' })])],
  ['alias in an unblock', bodyOf([{ ...unblock('<@x> a'), expanded: 'b a' }])],
  ['format 2 with restrictions only', bodyOf([restrict('a'), block('b')], { v: 2 })],
  ['format 1 with an allow', bodyOf([allow('a')], { v: 1 })],
  ['format 1 with an unblock', bodyOf([unblock('a')], { v: 1 })],
  ['format 1 with limits on a remove', bodyOf([restrict('a', { limits: { maxCalls: 1 } })], { v: 1 })],
  ['format 3', bodyOf([allow('a')], { v: 3 })],
  ['an unknown item field', bodyOf([allow('a', { reason: 'x' })])],
];

describe('policy-op format 2 of the browser equals the one of machine-core', () => {
  it('has the allow format constant', () => {
    expect(POLICY_OP_ALLOW_VERSION).toBe(2);
  });

  it.each(CASES)('%s: same decision and message, with and without allowWrites', (_n, value) => {
    expect(outcome(() => assertPolicyOpBody(value, WRITES))).toBe(outcome(() => coreAssert(value, WRITES)));
    expect(outcome(() => assertPolicyOpBody(value))).toBe(outcome(() => coreAssert(value)));
  });

  it('the set holds both accepted and refused bodies (the comparison is not vacuous)', () => {
    const results = CASES.map(([, v]) => outcome(() => coreAssert(v, WRITES)));
    expect(results.filter((r) => r === 'accepted').length).toBeGreaterThanOrEqual(8);
    expect(results.filter((r) => r !== 'accepted').length).toBeGreaterThanOrEqual(14);
  });

  it('refuses format 2 by default, naming the cause and the fix', () => {
    expect(outcome(() => assertPolicyOpBody(bodyOf([allow('a')])))).toMatch(/format 2.*does not take.*whole policy/);
  });

  it('isWideningItem agrees with the rule', () => {
    expect([allow('a'), unblock('a'), restrict('a'), block('a')].map(isWideningItem)).toEqual([true, true, false, false]);
  });
});

describe('policy-op format 2 build', () => {
  const sets: OpItem[][] = [[restrict('a'), block('b')], [allow('a')], [unblock('a'), restrict('b')], [allow('a', { limits: { maxCalls: 2 } }), block('c')]];

  it.each(sets.map((s, i) => [i, s] as const))('set %i: same body and same format as machine-core', (_i, items) => {
    const args = { target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items, id: 'O'.repeat(22) };
    expect(buildPolicyOp(args)).toEqual(coreBuild(args));
  });

  it('format 1 for restrictions only, 2 when an item widens', () => {
    const args = { target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW };
    expect(buildPolicyOp({ ...args, items: [restrict('a')] }).v).toBe(1);
    expect(buildPolicyOp({ ...args, items: [allow('a')] }).v).toBe(2);
  });

  it('refuses an alias in an allow at build, with the fix, the same message as machine-core', () => {
    const args = { target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items: [allow('a'), allow('<@x> a', { expanded: 'b a' })] };
    const web = outcome(() => buildPolicyOp(args));
    expect(web).toMatch(/items\[1\].*alias.*whole polic/);
    expect(web).toBe(outcome(() => coreBuild(args)));
  });
});

describe('policy-op format 2 fixed vector, shared with machine-core', () => {
  const vector = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'machine-core', 'src', 'fixtures', 'policyOpAllowVector.json'), 'utf8')) as {
    seedHex: string;
    adminKeyId: string;
    publicKey: string;
    input: { target: string; signer: string; now: number; id: string; windowSeconds: number; items: OpItem[] };
    body: CoreBody;
    canonicalBody: string;
    signature: string;
  };

  it('builds the same body and the same canonical bytes as the vector', () => {
    const body = buildPolicyOp({ ...vector.input, adminKeyId: vector.adminKeyId });
    expect(body).toEqual(vector.body);
    expect(canonicalize(body as never)).toBe(vector.canonicalBody);
  });

  it('signs the same signature as the vector (Ed25519 is deterministic), and machine-core signs it too', async () => {
    const pkcs8 = pkcs8FromSeed(new Uint8Array(Buffer.from(vector.seedHex, 'hex')));
    const key = await crypto.subtle.importKey('pkcs8', pkcs8 as BufferSource, 'Ed25519', false, ['sign']);
    const signed = await signPolicyOp(vector.body, key, WRITES);
    expect(signed.signature).toBe(vector.signature);
    expect(coreSign(vector.body, pkcs8, WRITES).signature).toBe(vector.signature);
  });

  it('a fresh random key signs the same bytes in both builds', async () => {
    const pair = newPair();
    const body = { ...vector.body, adminKeyId: coreKeyId(pair.publicKey) };
    const web = await signPolicyOp(body, await webKeyFrom(pair), WRITES);
    expect(web.signature).toBe(coreSign(body, pair.privateKeyPkcs8, WRITES).signature);
  });

  it('refuses to sign format 2 without the option (the signer of today never signs an allow by accident)', async () => {
    await expect(signPolicyOp(vector.body, await webKeyFrom(newPair()))).rejects.toThrow(/format 2/);
  });
});
