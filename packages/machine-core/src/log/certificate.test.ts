import { describe, expect, it } from 'vitest';
import { signAccepted } from './accepted.js';
import { buildCertificate, verifyCertificate, type DecisionCertificate } from './certificate.js';
import { majority } from './slotValue.js';
import { hashSlotValue } from './slotValue.js';
import { cmd, makeCluster } from './testCluster.js';

const value = { index: 1, prev: 'g', at: 1_010, command: cmd('m1:a') };
const ballot = { counter: 3, proposer: 'm2' };

function accepteds(c: ReturnType<typeof makeCluster>, voters: string[]) {
  return voters.map((id) => signAccepted({ slot: 1, ballot, valueHash: hashSlotValue(value), by: id }, c.keys.get(id)!.privateKeyPkcs8));
}

describe('majority', () => {
  it('is floor(n/2)+1', () => {
    expect([1, 2, 3, 4, 5].map(majority)).toEqual([1, 2, 2, 3, 3]);
  });
  it('refuses an empty or non-integer voting set size', () => {
    expect(() => majority(0)).toThrow(/voting set/);
  });
});

describe('decision certificate', () => {
  it('verifies with only the directory and the value', () => {
    const c = makeCluster(5);
    const r = buildCertificate({ slot: 1, ballot, valueHash: hashSlotValue(value), accepteds: accepteds(c, ['m1', 'm2', 'm3']), votingSet: c.ids, resolveKey: c.resolveKey });
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    expect(verifyCertificate(r.certificate, { votingSet: c.ids, resolveKey: c.resolveKey, value }).ok).toBe(true);
  });

  it('refuses a short certificate (a minority of signatures)', () => {
    const c = makeCluster(5);
    const r = buildCertificate({ slot: 1, ballot, valueHash: hashSlotValue(value), accepteds: accepteds(c, ['m1', 'm2']), votingSet: c.ids, resolveKey: c.resolveKey });
    expect(r.ok).toBe(false);
    const cert: DecisionCertificate = { slot: 1, ballot, valueHash: hashSlotValue(value), signatures: accepteds(c, ['m1', 'm2']).map((a) => ({ by: a.body.by, signature: a.signature })) };
    const v = verifyCertificate(cert, { votingSet: c.ids, resolveKey: c.resolveKey, value });
    expect(v).toMatchObject({ ok: false, reason: 'short' });
    if (!v.ok) {
      expect(v.message).toMatch(/3/);
    }
  });

  it('refuses a forged signature (signed by another key)', () => {
    const c = makeCluster(3);
    const good = accepteds(c, ['m1', 'm2']);
    const forged = signAccepted({ slot: 1, ballot, valueHash: hashSlotValue(value), by: 'm3' }, c.keys.get('m1')!.privateKeyPkcs8);
    const cert: DecisionCertificate = { slot: 1, ballot, valueHash: hashSlotValue(value), signatures: [...good, forged].map((a) => ({ by: a.body.by, signature: a.signature })) };
    expect(verifyCertificate(cert, { votingSet: c.ids, resolveKey: c.resolveKey, value })).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('refuses a duplicate signer even if the count would otherwise reach a majority', () => {
    const c = makeCluster(3);
    const [a] = accepteds(c, ['m1']);
    const cert: DecisionCertificate = { slot: 1, ballot, valueHash: hashSlotValue(value), signatures: [a!, a!].map((x) => ({ by: x.body.by, signature: x.signature })) };
    expect(verifyCertificate(cert, { votingSet: c.ids, resolveKey: c.resolveKey, value })).toMatchObject({ ok: false, reason: 'duplicate-signer' });
  });

  it('refuses a signer outside the voting set', () => {
    const c = makeCluster(4);
    const cert: DecisionCertificate = {
      slot: 1,
      ballot,
      valueHash: hashSlotValue(value),
      signatures: accepteds(c, ['m1', 'm2', 'm4']).map((x) => ({ by: x.body.by, signature: x.signature })),
    };
    expect(verifyCertificate(cert, { votingSet: ['m1', 'm2', 'm3'], resolveKey: c.resolveKey, value })).toMatchObject({ ok: false, reason: 'not-in-voting-set' });
  });

  it('refuses a value that does not match the certified hash', () => {
    const c = makeCluster(3);
    const cert: DecisionCertificate = { slot: 1, ballot, valueHash: hashSlotValue(value), signatures: accepteds(c, ['m1', 'm2']).map((x) => ({ by: x.body.by, signature: x.signature })) };
    expect(verifyCertificate(cert, { votingSet: c.ids, resolveKey: c.resolveKey, value: { ...value, at: 1_011 } })).toMatchObject({ ok: false, reason: 'value-mismatch' });
  });

  it('a signature for another slot or ballot does not verify under this certificate', () => {
    const c = makeCluster(3);
    const other = signAccepted({ slot: 2, ballot, valueHash: hashSlotValue(value), by: 'm2' }, c.keys.get('m2')!.privateKeyPkcs8);
    const [a] = accepteds(c, ['m1']);
    const cert: DecisionCertificate = { slot: 1, ballot, valueHash: hashSlotValue(value), signatures: [a!, other].map((x) => ({ by: x.body.by, signature: x.signature })) };
    expect(verifyCertificate(cert, { votingSet: c.ids, resolveKey: c.resolveKey, value })).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('refuses a malformed certificate loudly', () => {
    const c = makeCluster(3);
    expect(verifyCertificate({ nope: 1 }, { votingSet: c.ids, resolveKey: c.resolveKey })).toMatchObject({ ok: false, reason: 'malformed' });
  });
});
