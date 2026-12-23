import {
  OP_DEFAULT_WINDOW_SECONDS as CORE_DEFAULT_WINDOW,
  OP_MAX_BYTES as CORE_MAX_BYTES,
  OP_MAX_ITEMS as CORE_MAX_ITEMS,
  OP_MAX_WINDOW_SECONDS as CORE_MAX_WINDOW,
  POLICY_OP_DOMAIN as CORE_DOMAIN,
  POLICY_OP_LEVEL as CORE_LEVEL,
  POLICY_OP_VERSION as CORE_VERSION,
  assertPolicyOpBody as coreAssert,
  buildPolicyOp as coreBuild,
  keyId as coreKeyId,
  policyOpDigest as coreDigest,
  signPolicyOp as coreSign,
  verifyPolicyOp,
  type PolicyOpBody as CoreBody,
} from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, webKeyFrom } from '../test-support/kit.js';
import { verifyBody } from './signed.js';
import type { Json } from './canonical.js';
import { assertSignedPolicyOpSize, assertPolicyOpBody, buildPolicyOp, newOpId, policyOpDigest, POLICY_OP_DOMAIN, signPolicyOp, OP_DEFAULT_WINDOW_SECONDS, OP_MAX_BYTES, OP_MAX_ITEMS, OP_MAX_WINDOW_SECONDS, POLICY_OP_LEVEL, POLICY_OP_VERSION, type OpItem } from './policyOp.js';

// The restriction op of the page (policy-deltas-candidate.md 2.1): the browser copy of machine-core policyOp.ts. It must accept and refuse the SAME bodies with the SAME messages,
// compute the SAME digest, and sign the SAME bytes, so that a target verifies what the page signs and the reverse.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const PEER = '22222222-2222-4222-8222-222222222222';
const KEY = 'a'.repeat(32);
const ID = 'O'.repeat(22);

const remove = (text: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ list: 'defaults', shell: 'sh', text, action: 'remove', expanded: text, ...over });
const block = (text: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ list: 'deny', shell: 'sh', text, action: 'put', expanded: text, ...over });

const body = (items: Array<Record<string, unknown>> = [remove('uptime')], over: Record<string, unknown> = {}): Record<string, unknown> => ({
  v: 1,
  level: 1,
  id: ID,
  target: TARGET,
  adminKeyId: KEY,
  signer: SIGNER,
  issuedAt: NOW,
  notBefore: NOW,
  notAfter: NOW + 3 * 86_400,
  items,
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

const LONG = 'x'.repeat(2000);

const CASES: Array<[string, Record<string, unknown>]> = [
  ['remove from the defaults', body()],
  ['remove with scope all', body([remove('uptime', { scope: 'all' })])],
  ['remove with scope list', body([remove('uptime', { scope: 'list' })])],
  ['scope on a peer list', body([remove('uptime', { list: `peers.${PEER}`, scope: 'all' })])],
  ['scope on a block', body([block('reboot', { scope: 'all' })])],
  ['scope of another value', body([remove('uptime', { scope: 'some' })])],
  ['remove from a peer list', body([remove('uptime', { list: `peers.${PEER}` })])],
  ['block', body([block('reboot')])],
  ['an allow (put on defaults)', body([remove('uptime', { action: 'put' })])],
  ['an unblock (remove on deny)', body([remove('reboot', { list: 'deny' })])],
  ['list of another name', body([remove('uptime', { list: 'allowed' })])],
  ['peer list with an upper case uuid', body([remove('uptime', { list: `peers.${PEER.toUpperCase()}` })])],
  ['peer list with a version 1 uuid', body([remove('uptime', { list: 'peers.22222222-2222-1222-8222-222222222222' })])],
  ['unknown shell', body([remove('uptime', { shell: 'zsh' })])],
  ['unknown action', body([remove('uptime', { action: 'drop' })])],
  ['unknown item field', body([remove('uptime', { reason: 'x' })])],
  ['item not an object', body(['x' as unknown as Record<string, unknown>])],
  ['item an array', body([[] as unknown as Record<string, unknown>])],
  ['text not a string', body([remove('uptime', { text: 5 })])],
  ['empty text', body([remove('', { expanded: '' })])],
  ['text with a control character', body([remove('a\nb', { expanded: 'a\nb' })])],
  ['text above the command limit', body([remove(LONG)])],
  ['expanded not a string', body([remove('uptime', { expanded: 5 })])],
  ['alias text with a plain expansion', body([remove('<@flow> show', { expanded: '/usr/bin/flow show' })])],
  ['expanded still holding <@', body([remove('<@flow> show', { expanded: '<@flow> show' })])],
  ['plain text with a different expansion', body([remove('uptime', { expanded: 'uptime -p' })])],
  ['two items', body([remove('uptime'), block('reboot')])],
  ['32 items', body(Array.from({ length: CORE_MAX_ITEMS }, (_, i) => remove(`cmd${i}`)))],
  ['33 items', body(Array.from({ length: CORE_MAX_ITEMS + 1 }, (_, i) => remove(`cmd${i}`)))],
  ['no items', body([])],
  ['items not a list', body([], { items: 'x' })],
  ['body an array', [] as unknown as Record<string, unknown>],
  ['unknown body field', body([remove('uptime')], { extra: 1 })],
  ['missing id', without(body(), 'id')],
  ['missing level', without(body(), 'level')],
  ['version 2', body([remove('uptime')], { v: 2 })],
  ['level 0', body([remove('uptime')], { level: 0 })],
  ['level 2', body([remove('uptime')], { level: 2 })],
  ['level 1.5', body([remove('uptime')], { level: 1.5 })],
  ['id too short', body([remove('uptime')], { id: 'abc' })],
  ['id with a bad character', body([remove('uptime')], { id: `${'O'.repeat(21)}+` })],
  ['target not a uuid', body([remove('uptime')], { target: 'nope' })],
  ['target upper case', body([remove('uptime')], { target: TARGET.toUpperCase() })],
  ['adminKeyId too short', body([remove('uptime')], { adminKeyId: 'abc' })],
  ['signer not a uuid', body([remove('uptime')], { signer: 'nope' })],
  ['issuedAt a string', body([remove('uptime')], { issuedAt: 'now' })],
  ['issuedAt zero', body([remove('uptime')], { issuedAt: 0 })],
  ['notBefore not an integer', body([remove('uptime')], { notBefore: 1.5 })],
  ['notAfter equal to notBefore', body([remove('uptime')], { notAfter: NOW })],
  ['window of exactly 30 days', body([remove('uptime')], { notAfter: NOW + CORE_MAX_WINDOW })],
  ['window above 30 days', body([remove('uptime')], { notAfter: NOW + CORE_MAX_WINDOW + 1 })],
  ['null body', null as unknown as Record<string, unknown>],
];

describe('policy-op of the browser equals the one of machine-core', () => {
  it('has the same constants', () => {
    expect(POLICY_OP_DOMAIN).toBe(CORE_DOMAIN);
    expect(POLICY_OP_DOMAIN).toBe('machine/policy-op/v1');
    expect(POLICY_OP_VERSION).toBe(CORE_VERSION);
    expect(POLICY_OP_LEVEL).toBe(CORE_LEVEL);
    expect(OP_DEFAULT_WINDOW_SECONDS).toBe(CORE_DEFAULT_WINDOW);
    expect(OP_MAX_WINDOW_SECONDS).toBe(CORE_MAX_WINDOW);
    expect(OP_MAX_ITEMS).toBe(CORE_MAX_ITEMS);
    expect(OP_MAX_BYTES).toBe(CORE_MAX_BYTES);
  });

  it.each(CASES)('%s: same decision, same message', (_name, value) => {
    expect(outcome(() => assertPolicyOpBody(value))).toBe(outcome(() => coreAssert(value)));
  });

  it('the set holds both accepted and refused bodies (the comparison is not vacuous)', () => {
    const results = CASES.map(([, value]) => outcome(() => coreAssert(value)));
    expect(results.filter(r => r === 'accepted').length).toBeGreaterThan(5);
    expect(results.filter(r => r !== 'accepted').length).toBeGreaterThan(30);
  });

  it('the refusals name the cause and the fix', () => {
    expect(outcome(() => assertPolicyOpBody(body([remove('uptime', { action: 'put' })])))).toMatch(/allow is never an op.*machine admin allow/);
    expect(outcome(() => assertPolicyOpBody(body([remove('reboot', { list: 'deny' })])))).toMatch(/unblock.*never an op.*machine admin block/);
    expect(outcome(() => assertPolicyOpBody(body(Array.from({ length: 33 }, (_, i) => remove(`c${i}`)))))).toMatch(/split the batch/);
  });
});

describe('policy-op: build', () => {
  const items = [remove('uptime')] as unknown as OpItem[];

  it('builds the same body as machine-core for the same input', () => {
    const input = { target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items, id: ID };
    expect(buildPolicyOp(input)).toEqual(coreBuild(input as never));
    expect(buildPolicyOp({ ...input, windowSeconds: 3600 })).toEqual(coreBuild({ ...input, windowSeconds: 3600 } as never));
  });

  it('defaults to 3 days, a fresh id each time of 22 base64url characters, notBefore = issuedAt = now', () => {
    const a = buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items });
    const b = buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items });
    expect(a.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(a.id).not.toBe(b.id);
    expect(newOpId()).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(a.notAfter - a.notBefore).toBe(3 * 86_400);
    expect(a.issuedAt).toBe(NOW);
    expect(a.notBefore).toBe(NOW);
    expect(() => assertPolicyOpBody(a)).not.toThrow();
  });

  it.each([0, -1, 1.5, 30 * 86_400 + 1])('refuses a window of %s seconds, naming the limit', window => {
    expect(() => buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items, windowSeconds: window })).toThrow(/between 1 second and 30 days/);
  });
});

describe('policy-op: digest and signature agree with machine-core', () => {
  it('gives the same digest for the same signed op, whatever the key order of the object', async () => {
    const admin = newPair();
    const b = body([remove('uptime'), block('reboot')]);
    const signed = coreSign(b as unknown as CoreBody, admin.privateKeyPkcs8);
    expect(await policyOpDigest(signed)).toBe(coreDigest(signed));
    const reordered = { signature: signed.signature, body: Object.fromEntries(Object.entries(signed.body).reverse()) };
    expect(await policyOpDigest(reordered as never)).toBe(coreDigest(signed));
    expect(await policyOpDigest(signed)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('signs the same bytes as machine-core (Ed25519 is deterministic)', async () => {
    const admin = newPair();
    const b = body([remove('uptime'), block('reboot')], { adminKeyId: coreKeyId(admin.publicKey) });
    const web = await signPolicyOp(b as never, await webKeyFrom(admin));
    expect(web.signature).toBe(coreSign(b as unknown as CoreBody, admin.privateKeyPkcs8).signature);
    expect(web.body).toEqual(b);
  });

  it('a target verifies what the page signed, and the page verifies what the CLI signed', async () => {
    const admin = newPair();
    const b = body([remove('uptime')], { adminKeyId: coreKeyId(admin.publicKey) });
    const web = await signPolicyOp(b as never, await webKeyFrom(admin));
    expect(verifyPolicyOp(web, { adminPublicKey: admin.publicKey, targetUuid: TARGET })).toMatchObject({ ok: true });
    const core = coreSign(b as unknown as CoreBody, admin.privateKeyPkcs8);
    expect(await verifyBody(POLICY_OP_DOMAIN, core as unknown as { body: Json; signature: string }, admin.publicKey)).toBe(true);
  });

  it('is refused by the target when signed by another key, and a policy signature never verifies as an op', async () => {
    const admin = newPair();
    const b = body([remove('uptime')], { adminKeyId: coreKeyId(admin.publicKey) });
    const other = await signPolicyOp(b as never, await webKeyFrom(newPair()));
    expect(verifyPolicyOp(other, { adminPublicKey: admin.publicKey, targetUuid: TARGET })).toMatchObject({ ok: false, reason: 'bad-signature' });
    const { signBody } = await import('./signed.js');
    const wrongDomain = await signBody('machine/policy/v1', b as unknown as Json, await webKeyFrom(admin));
    expect(verifyPolicyOp(wrongDomain, { adminPublicKey: admin.publicKey, targetUuid: TARGET })).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('refuses to sign an invalid body, naming the cause, before anything is signed', async () => {
    const admin = newPair();
    await expect(signPolicyOp(body([remove('uptime', { action: 'put' })]) as never, await webKeyFrom(admin))).rejects.toThrow(/never an op/);
  });
});

describe('policy-op: the 16 KiB limit', () => {
  // Each item holds its text and its expansion (1500 characters each): 4 items are about 12.5 KB (they fit), 6 are about 18.8 KB (over the limit).
  const big = (n: number): Record<string, unknown> => body(Array.from({ length: n }, (_, i) => block(`${'y'.repeat(1500)}${i}`)));

  it('refuses at sign time with the same message as machine-core, and accepts what fits', async () => {
    const admin = newPair();
    const over = big(6);
    const coreMessage = outcome(() => coreSign(over as unknown as CoreBody, admin.privateKeyPkcs8));
    expect(coreMessage).toMatch(/16 KiB/);
    await expect(signPolicyOp(over as never, await webKeyFrom(admin))).rejects.toThrow(coreMessage.replace(/^refused: /, ''));
    const fits = big(4);
    expect(await signPolicyOp(fits as never, await webKeyFrom(admin))).toMatchObject({ body: fits });
  });

  it('assertSignedPolicyOpSize counts the signature (a placeholder when unsigned) and names the fix', () => {
    expect(() => assertSignedPolicyOpSize(big(4))).not.toThrow();
    expect(() => assertSignedPolicyOpSize(big(6))).toThrow(/limit is 16 KiB: split the batch in several ops/);
  });
});
