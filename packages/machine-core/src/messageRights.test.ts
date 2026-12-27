import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import {
  acceptMessageRights,
  ALLOW_SYNC_TOPIC,
  LOG_TOPICS,
  applyMessageRight,
  impliedByEnrolment,
  assertMessageRightsBody,
  messageRightsWidenings,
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
    if (r.ok) {
      throw new Error('expected a refusal');
    }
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
    if (r.ok) {
      throw new Error('expected a refusal');
    }
    expect(r.fix).toBe('machine admin message-rights allow task laptop mac-m2');
  });

  // D-LOG-13: the 7 topics of the ordered log are implied by enrolment (the admin signature on the registration), no manifest entry needed.
  // The caller has already proven the origin is enrolled (registered, not revoked) before asking.
  describe('log topics (D-LOG-13)', () => {
    it('exactly the 8 log topics (the 7 of the log and log-outcome, D-LOG-OUTCOME-IMPLIED) are implied by enrolment', () => {
      expect([...LOG_TOPICS]).toHaveLength(8);
      expect(LOG_TOPICS).toContain('log-outcome');
      for (const t of LOG_TOPICS) expect(impliedByEnrolment(t)).toBe(true);
      for (const t of ['task', 'log', 'log-prepare-x', 'chat']) expect(impliedByEnrolment(t)).toBe(false);
    });
  });

  // D-LOG-14: the topic that carries the view of an allow list is implied by enrolment too (prediction data, grants nothing).
  it('allow-sync is implied by enrolment, the log topics stay 8', () => {
    expect(ALLOW_SYNC_TOPIC).toBe('allow-sync');
    expect(impliedByEnrolment(ALLOW_SYNC_TOPIC)).toBe(true);
    expect([...LOG_TOPICS]).toHaveLength(8);
    expect(impliedByEnrolment('allow-sync-x')).toBe(false);
  });

  it('no manifest at all is a refusal that says how to create one', () => {
    const r = rightFor(undefined, YOGA, 'task', MAC);
    if (r.ok) {
      throw new Error('expected a refusal');
    }
    expect(r.reason).toBe('not-allowed');
    expect(r.fix).toBe(`machine admin message-rights allow task ${YOGA} ${MAC}`);
  });
});

describe('body validation', () => {
  it('a body that still carries k (even invalid or undefined) is refused loudly, with cause and fix', () => {
    const { admin, body } = setup();
    for (const k of [2, 0, '2', undefined]) {
      expect(() => assertMessageRightsBody({ ...body, k })).toThrow(/this build has no K.*remove "k"/);
    }
    expect(() => signMessageRights({ ...body, k: 2 } as MessageRightsBody, admin.privateKeyPkcs8)).toThrow(/remove "k"/);
    const signed = signMessageRights(body, admin.privateKeyPkcs8);
    expect(verifyMessageRights({ ...signed, body: { ...body, k: 2 } as MessageRightsBody }, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('the signed body holds no k key and the version stays 1', () => {
    const { admin, body } = setup();
    const signed = signMessageRights(body, admin.privateKeyPkcs8);
    expect(Object.keys(signed.body)).not.toContain('k');
    expect(signed.body.v).toBe(1);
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
    const { admin, body } = setup();
    expect(() => signMessageRights({ ...body, serial: 0 }, admin.privateKeyPkcs8)).toThrow(/serial/);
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
  it('lists added rights, nothing for a narrowing', () => {
    const { body } = setup();
    const more: MessageRightsBody = { ...body, rights: [{ receiver: MAC, origin: THIRD, topics: ['task'] }, ...body.rights].sort((a, b) => (a.origin < b.origin ? -1 : 1)) };
    expect(messageRightsWidenings(body, more)).toEqual([`${THIRD} may send task to ${MAC}`]);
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
