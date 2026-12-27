import { describe, expect, it } from 'vitest';
import { CARRY_ACK_DOMAIN, CARRY_ACK_OUTCOMES, buildCarryAck, parseCarryAck, verifyCarryAck } from './carryAck.js';
import { documentId } from './document.js';
import { generateSigningKeyPair } from './keys.js';
import type { Json } from './canonical.js';
import { signDocument } from './signed.js';

const NOW = 1_800_000_000;
const TO = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const addressee = generateSigningKeyPair();
const intruder = generateSigningKeyPair();
const id = documentId('ack:1');
const input = { id, to: TO, outcome: 'installed' as const, exp: NOW + 1000 };
const known = (uuid: string): string | undefined => (uuid === TO ? addressee.publicKey : undefined);

describe('carry-ack', () => {
  it('the domain is machine/carry-ack/v1 and the outcomes are installed, already-installed, superseded', () => {
    expect(CARRY_ACK_DOMAIN).toBe('machine/carry-ack/v1');
    expect([...CARRY_ACK_OUTCOMES]).toEqual(['installed', 'already-installed', 'superseded']);
  });

  it('an ack built by the addressee verifies against the registration the carrier holds', () => {
    const ack = buildCarryAck(input, addressee.privateKeyPkcs8);
    expect(ack).toMatchObject({ v: 1, ...input });
    expect(verifyCarryAck(ack, known)).toEqual({ status: 'verified', ack });
  });

  it('is the signature of the canonical {v,id,to,outcome,exp} under the domain', () => {
    const ack = buildCarryAck(input, addressee.privateKeyPkcs8);
    expect(ack.sig).toBe(signDocument(CARRY_ACK_DOMAIN, { v: 1, ...input } as unknown as Json, addressee.privateKeyPkcs8));
  });

  for (const [label, change] of [
    ['another id', { id: documentId('ack:2') }],
    ['another to', { to: OTHER }],
    ['another outcome', { outcome: 'superseded' }],
    ['another exp', { exp: NOW + 1001 }],
  ] as const) {
    it(`fails when ${label} is substituted after signing`, () => {
      const ack = { ...buildCarryAck(input, addressee.privateKeyPkcs8), ...change };
      const r = verifyCarryAck(ack, (u) => addressee.publicKey && (u === TO || u === OTHER) ? addressee.publicKey : undefined);
      expect(r.status).toBe('invalid');
      if (r.status !== 'verified') {
        expect(r.message.length).toBeGreaterThan(20);
      }
    });
  }

  it('fails when the signer is not the addressee', () => {
    const r = verifyCarryAck(buildCarryAck(input, intruder.privateKeyPkcs8), known);
    expect(r.status).toBe('invalid');
  });

  it('an ack for an unknown addressee is unverifiable, never verified', () => {
    const r = verifyCarryAck(buildCarryAck({ ...input, to: OTHER }, addressee.privateKeyPkcs8), known);
    expect(r.status).toBe('unverifiable');
    if (r.status === 'unverifiable') {
      expect(r.message).toContain(OTHER);
    }
  });

  it('the outcome refused cannot be built, nor any unknown outcome, nor a malformed id or addressee', () => {
    expect(() => buildCarryAck({ ...input, outcome: 'refused' as never }, addressee.privateKeyPkcs8)).toThrow(/never acknowledged|refus/);
    expect(() => buildCarryAck({ ...input, outcome: 'waiting' as never }, addressee.privateKeyPkcs8)).toThrow(/outcome/);
    expect(() => buildCarryAck({ ...input, id: 'short' }, addressee.privateKeyPkcs8)).toThrow(/id/);
    expect(() => buildCarryAck({ ...input, to: 'nope' }, addressee.privateKeyPkcs8)).toThrow(/to/);
    expect(() => buildCarryAck({ ...input, exp: 1.5 }, addressee.privateKeyPkcs8)).toThrow(/exp/);
  });

  it('a signed ack carrying outcome refused is invalid on the receiving side even when the signature is genuine', () => {
    const body = { v: 1, id, to: TO, outcome: 'refused', exp: NOW + 1000 };
    const ack = { ...body, sig: signDocument(CARRY_ACK_DOMAIN, body as unknown as Json, addressee.privateKeyPkcs8) };
    expect(parseCarryAck(ack)).toMatchObject({ ok: false, message: expect.stringContaining('refused') });
    expect(verifyCarryAck(ack, known).status).toBe('invalid');
  });

  it('parse refuses an unknown field, a non-object, a wrong version and a missing field, each with a message', () => {
    const ack = buildCarryAck(input, addressee.privateKeyPkcs8);
    expect(parseCarryAck(ack)).toEqual({ ok: true, ack });
    expect(parseCarryAck({ ...ack, extra: 1 })).toMatchObject({ ok: false, message: expect.stringContaining('unknown field "extra"') });
    expect(parseCarryAck(null)).toMatchObject({ ok: false });
    expect(parseCarryAck([])).toMatchObject({ ok: false });
    expect(parseCarryAck({ ...ack, v: 2 })).toMatchObject({ ok: false });
    const { sig: _sig, ...noSig } = ack;
    expect(parseCarryAck(noSig)).toMatchObject({ ok: false, message: expect.stringContaining('sig') });
  });
});
