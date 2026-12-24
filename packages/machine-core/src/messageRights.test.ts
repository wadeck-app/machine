import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import {
  acceptMessageRights,
  applyMessageRight,
  assertMessageRightsBody,
  messageRightsWidenings,
  quorumK,
  rightFor,
  signMessageRights,
  verifyMessageRights,
  type MessageRightsBody,
} from './messageRights.js';

const YOGA = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const MAC = '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d';
const THIRD = '11111111-1111-4111-8111-111111111111';
const NOW = 1_800_000_000;

function setup(overrides: Partial<MessageRightsBody> = {}) {
  const admin = generateSigningKeyPair();
  const body: MessageRightsBody = {
    v: 1,
    adminKeyId: keyId(admin.publicKey),
    serial: NOW,
    issuedAt: NOW,
    k: 2,
    rights: [{ receiver: MAC, origin: YOGA, topics: ['task'] }],
    ...overrides,
  };
  return { admin, body };
}

describe('rightFor', () => {
  it('ok for an origin listed with the topic on this receiver', () => {
    const { body } = setup();
    expect(rightFor(body, YOGA, 'task', MAC)).toEqual({ ok: true });
  });

  it('an origin without the task right is refused and the error names the command to allow it', () => {
    const { body } = setup();
    const r = rightFor(body, THIRD, 'task', MAC);
    expect(r).toMatchObject({ ok: false, reason: 'not-allowed' });
    if (r.ok) throw new Error('expected a refusal');
    expect(r.fix).toBe(`machine admin message-rights allow task ${THIRD} ${MAC}`);
    expect(r.cause).toContain(THIRD);
    expect(r.cause).toContain('task');
    expect(r.cause).toContain(MAC);
  });

  it('the right is per receiver, per origin and per topic', () => {
    const { body } = setup();
    expect(rightFor(body, YOGA, 'task', THIRD)).toMatchObject({ ok: false });
    expect(rightFor(body, YOGA, 'other', MAC)).toMatchObject({ ok: false });
    expect(rightFor(body, MAC, 'task', MAC)).toMatchObject({ ok: false });
  });

  it('the fix uses the names given by the caller when it has them', () => {
    const { body } = setup();
    const r = rightFor(body, THIRD, 'task', MAC, { nameOf: (u) => (u === THIRD ? 'laptop' : 'mac-m2') });
    if (r.ok) throw new Error('expected a refusal');
    expect(r.fix).toBe('machine admin message-rights allow task laptop mac-m2');
  });

  it('no manifest at all is a refusal that says how to create one', () => {
    const r = rightFor(undefined, YOGA, 'task', MAC);
    if (r.ok) throw new Error('expected a refusal');
    expect(r.reason).toBe('not-allowed');
    expect(r.fix).toBe(`machine admin message-rights allow task ${YOGA} ${MAC}`);
  });
});

describe('quorumK', () => {
  it('returns K when 1 <= K <= machine count', () => {
    const { body } = setup({ k: 2 });
    expect(quorumK(body, 3)).toEqual({ ok: true, k: 2 });
    expect(quorumK(body, 2)).toEqual({ ok: true, k: 2 });
  });

  it('K above the machine count is refused loudly, with the command to fix it', () => {
    const { body } = setup({ k: 3 });
    const r = quorumK(body, 2);
    if (r.ok) throw new Error('expected a refusal');
    expect(r.cause).toContain('3');
    expect(r.cause).toContain('2');
    expect(r.fix).toBe('machine admin message-rights k 2');
  });

  it('a manifest with no K is refused when read for the quorum', () => {
    const { body } = setup();
    const { k: _k, ...noK } = body;
    const r = quorumK(noK as unknown as MessageRightsBody, 3);
    expect(r.ok).toBe(false);
  });

  it('a network of no machine is refused', () => {
    expect(quorumK(setup().body, 0)).toMatchObject({ ok: false });
  });
});

describe('body validation', () => {
  it('K below 1, not an integer or above the cap is refused loudly', () => {
    for (const k of [0, -1, 1.5, Number.NaN, '2', 1000]) {
      const { body } = setup({ k: k as number });
      expect(() => assertMessageRightsBody(body)).toThrow(/message-rights: k must be/);
    }
  });

  it('refuses unknown fields, bad uuids, bad topics, unsorted or duplicate entries', () => {
    const { body } = setup();
    expect(() => assertMessageRightsBody({ ...body, extra: 1 })).toThrow(/unknown field "extra"/);
    expect(() => assertMessageRightsBody({ ...body, rights: [{ receiver: 'x', origin: YOGA, topics: ['task'] }] })).toThrow(/receiver/);
    expect(() => assertMessageRightsBody({ ...body, rights: [{ receiver: MAC, origin: YOGA, topics: ['Task!'] }] })).toThrow(/topic/);
    expect(() => assertMessageRightsBody({ ...body, rights: [{ receiver: MAC, origin: YOGA, topics: [] }] })).toThrow(/at least one topic/);
    expect(() => assertMessageRightsBody({ ...body, rights: [{ receiver: MAC, origin: YOGA, topics: ['b', 'a'] }] })).toThrow(/sorted/);
    expect(() => assertMessageRightsBody({ ...body, rights: [{ receiver: MAC, origin: YOGA, topics: ['task'] }, { receiver: MAC, origin: YOGA, topics: ['task'] }] })).toThrow(/duplicate/);
  });

  it('signing refuses an invalid body: nothing is signed', () => {
    const { admin, body } = setup({ k: 0 });
    expect(() => signMessageRights(body, admin.privateKeyPkcs8)).toThrow(/k must be/);
  });
});

describe('signature (hard rule 4)', () => {
  it('verifies a manifest signed by the pinned admin key', () => {
    const { admin, body } = setup();
    const signed = signMessageRights(body, admin.privateKeyPkcs8);
    expect(verifyMessageRights(signed, { adminPublicKey: admin.publicKey })).toEqual({ ok: true, body });
  });

  it('a widened manifest without admin signature is refused (right added after signing)', () => {
    const { admin, body } = setup();
    const signed = signMessageRights(body, admin.privateKeyPkcs8);
    const widened = { ...signed, body: { ...body, rights: [...body.rights, { receiver: MAC, origin: THIRD, topics: ['task'] }].sort((a, b) => (a.origin < b.origin ? -1 : 1)) } };
    expect(verifyMessageRights(widened, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: false, reason: 'bad-signature' });
    expect(acceptMessageRights(signed, widened, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('K lowered after signing is refused too (it widens who can claim)', () => {
    const { admin, body } = setup({ k: 3 });
    const signed = signMessageRights(body, admin.privateKeyPkcs8);
    expect(verifyMessageRights({ ...signed, body: { ...body, k: 1 } }, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('a widened manifest signed by another key, or with no signature, is refused', () => {
    const { admin, body } = setup();
    const other = generateSigningKeyPair();
    const forged = signMessageRights({ ...body, adminKeyId: keyId(other.publicKey) }, other.privateKeyPkcs8);
    expect(verifyMessageRights(forged, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: false, reason: 'wrong-admin-key' });
    const unsigned = { body } as never;
    expect(verifyMessageRights(unsigned, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('an older signed manifest cannot replace a newer one (a replayed wider manifest does not come back)', () => {
    const { admin, body } = setup();
    const wide = signMessageRights({ ...body, serial: NOW, rights: [{ receiver: MAC, origin: THIRD, topics: ['task'] }, ...body.rights].sort((a, b) => (a.origin < b.origin ? -1 : 1)) }, admin.privateKeyPkcs8);
    const narrow = signMessageRights({ ...body, serial: NOW + 1 }, admin.privateKeyPkcs8);
    expect(acceptMessageRights(narrow, wide, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: false, reason: 'not-newer' });
    expect(acceptMessageRights(wide, narrow, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: true });
    expect(acceptMessageRights(undefined, wide, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: true });
  });
});

describe('widenings', () => {
  it('lists added rights and a lowered K, nothing for a narrowing', () => {
    const { body } = setup({ k: 2 });
    const more: MessageRightsBody = { ...body, k: 1, rights: [{ receiver: MAC, origin: THIRD, topics: ['task'] }, ...body.rights].sort((a, b) => (a.origin < b.origin ? -1 : 1)) };
    expect(messageRightsWidenings(body, more)).toEqual([`${THIRD} may send task to ${MAC}`, 'K lowered from 2 to 1']);
    expect(messageRightsWidenings(more, body)).toEqual([]);
    expect(messageRightsWidenings(undefined, body)).toEqual([`${YOGA} may send task to ${MAC}`]);
  });
});

describe('applyMessageRight', () => {
  it('allow adds a sorted entry and topic, remove drops the topic and an emptied entry', () => {
    const base = setup().body.rights;
    const added = applyMessageRight(base, { kind: 'allow', receiver: MAC, origin: YOGA, topic: 'flow' });
    expect(added).toEqual([{ receiver: MAC, origin: YOGA, topics: ['flow', 'task'] }]);
    expect(applyMessageRight(added, { kind: 'allow', receiver: MAC, origin: YOGA, topic: 'task' })).toEqual(added);
    const two = applyMessageRight(added, { kind: 'allow', receiver: YOGA, origin: MAC, topic: 'task' });
    expect(two.map((e) => e.receiver)).toEqual([YOGA, MAC].sort());
    expect(applyMessageRight(base, { kind: 'remove', receiver: MAC, origin: YOGA, topic: 'task' })).toEqual([]);
    expect(applyMessageRight(base, { kind: 'remove', receiver: MAC, origin: YOGA, topic: 'nope' })).toEqual(base);
  });
});
