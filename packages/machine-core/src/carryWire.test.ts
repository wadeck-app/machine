import { describe, expect, it } from 'vitest';
import { buildCarryAck } from './carryAck.js';
import { CARRY_PUT_FRAME_BYTES } from './carry.js';
import {
  CARRY_HAVE_MAX_ACKS,
  CARRY_HAVE_MAX_HELD,
  buildCarryAckFrame,
  buildCarryDoc,
  buildCarryHave,
  buildCarryStored,
  buildCarryWant,
  parseCarryAckFrame,
  parseCarryDoc,
  parseCarryHave,
  parseCarryStored,
  parseCarryWant,
} from './carryWire.js';
import { DOCUMENT_DOMAIN_V2, documentId, type SignedDocument } from './document.js';
import { generateSigningKeyPair } from './keys.js';
import { signDocument } from './signed.js';
import type { Json } from './canonical.js';

const NOW = 1_800_000_000;
const TO = '11111111-1111-4111-8111-111111111111';
const key = generateSigningKeyPair();
const ids = (n: number, from = 0): string[] => Array.from({ length: n }, (_, i) => documentId(`wire:${from + i}`));
const acks = (n: number) => ids(n).map((id) => buildCarryAck({ id, to: TO, outcome: 'installed', exp: NOW + 1000 }, key.privateKeyPkcs8));
const document = (): SignedDocument => {
  const body = { v: 2, kind: 'policy', to: TO, id: documentId('wire:doc'), issuedAt: NOW - 10, expiresAt: NOW + 1000, payload: { sealed: 'c2VhbGVk' } };
  return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, key.privateKeyPkcs8) } as unknown as SignedDocument;
};

describe('carry-have', () => {
  it('the caps are 128 held ids and 128 acks', () => {
    expect([CARRY_HAVE_MAX_HELD, CARRY_HAVE_MAX_ACKS]).toEqual([128, 128]);
  });

  it('parses carry-have with 128+128', () => {
    const frame = buildCarryHave({ held: ids(128), acks: acks(128) });
    const r = parseCarryHave(JSON.parse(JSON.stringify(frame)));
    expect(r).toMatchObject({ ok: true });
    if (r.ok) {
      expect([r.held.length, r.acks.length]).toEqual([128, 128]);
    }
  });

  it('refuses 129 ids and 129 acks, naming the cap', () => {
    expect(parseCarryHave({ type: 'carry-have', held: ids(129), acks: [] })).toMatchObject({ ok: false, message: expect.stringContaining('128') });
    expect(parseCarryHave({ type: 'carry-have', held: [], acks: acks(129) })).toMatchObject({ ok: false, message: expect.stringContaining('128') });
  });

  it('refuses an unknown field, a wrong type, a bad id, a duplicate id and a bad ack, each with a message', () => {
    const base = { type: 'carry-have', held: ids(2), acks: [] };
    expect(parseCarryHave({ ...base, extra: 1 })).toMatchObject({ ok: false, message: expect.stringContaining('unknown field "extra"') });
    expect(parseCarryHave({ ...base, type: 'carry-want' })).toMatchObject({ ok: false });
    expect(parseCarryHave({ ...base, held: ['short'] })).toMatchObject({ ok: false, message: expect.stringContaining('held[0]') });
    expect(parseCarryHave({ ...base, held: [ids(1)[0], ids(1)[0]] })).toMatchObject({ ok: false, message: expect.stringContaining('twice') });
    expect(parseCarryHave({ ...base, acks: [{ ...acks(1)[0], extra: 1 }] })).toMatchObject({ ok: false, message: expect.stringContaining('acks[0]') });
    expect(parseCarryHave({ ...base, held: 'x' })).toMatchObject({ ok: false });
    expect(parseCarryHave(null)).toMatchObject({ ok: false });
    expect(parseCarryHave([])).toMatchObject({ ok: false });
  });

  it('refuses a frame over the cap', () => {
    const big = { type: 'carry-have', held: [], acks: [], pad: 'x'.repeat(CARRY_PUT_FRAME_BYTES) };
    expect(parseCarryHave(big)).toMatchObject({ ok: false, message: expect.stringContaining(String(CARRY_PUT_FRAME_BYTES)) });
  });

  it('refuses an unserializable frame', () => {
    const cyclic: Record<string, unknown> = { type: 'carry-have', held: [], acks: [] };
    cyclic['self'] = cyclic;
    expect(parseCarryHave(cyclic)).toMatchObject({ ok: false });
  });
});

describe('carry-want, carry-doc, carry-stored, carry-ack frames', () => {
  it('carry-want round-trips and refuses a bad id or an unknown field', () => {
    const id = ids(1)[0]!;
    expect(parseCarryWant(buildCarryWant(id))).toEqual({ ok: true, id });
    expect(parseCarryWant({ type: 'carry-want', id: 'x' })).toMatchObject({ ok: false });
    expect(parseCarryWant({ type: 'carry-want', id, more: 1 })).toMatchObject({ ok: false, message: expect.stringContaining('unknown field "more"') });
  });

  it('carry-doc round-trips and refuses a non-object document, an unknown field and an oversized frame', () => {
    const d = document();
    expect(parseCarryDoc(buildCarryDoc(d))).toEqual({ ok: true, document: d });
    expect(parseCarryDoc({ type: 'carry-doc', document: 'x' })).toMatchObject({ ok: false });
    expect(parseCarryDoc({ type: 'carry-doc', document: d, extra: 1 })).toMatchObject({ ok: false });
    expect(parseCarryDoc({ type: 'carry-doc', document: { body: {}, signature: 'x'.repeat(CARRY_PUT_FRAME_BYTES) } })).toMatchObject({ ok: false, message: expect.stringContaining(String(CARRY_PUT_FRAME_BYTES)) });
  });

  it('carry-stored: stored and duplicate carry no reason, refused needs a reason and a message', () => {
    const id = ids(1)[0]!;
    expect(parseCarryStored(buildCarryStored({ id, status: 'stored' }))).toEqual({ ok: true, id, status: 'stored' });
    expect(parseCarryStored(buildCarryStored({ id, status: 'duplicate' }))).toMatchObject({ ok: true, status: 'duplicate' });
    const refused = buildCarryStored({ id, status: 'refused', reason: 'quota', message: 'this carrier is full' });
    expect(parseCarryStored(refused)).toEqual({ ok: true, id, status: 'refused', reason: 'quota', message: 'this carrier is full' });
    expect(parseCarryStored({ type: 'carry-stored', id, status: 'refused' })).toMatchObject({ ok: false, message: expect.stringContaining('reason') });
    expect(parseCarryStored({ type: 'carry-stored', id, status: 'stored', reason: 'x' })).toMatchObject({ ok: false });
    expect(parseCarryStored({ type: 'carry-stored', id, status: 'weird' })).toMatchObject({ ok: false, message: expect.stringContaining('status') });
    expect(() => buildCarryStored({ id, status: 'refused' } as never)).toThrow(/reason/);
  });

  it('carry-ack frame carries 1 to 128 acks, refuses 0, 129 and an unknown field', () => {
    expect(parseCarryAckFrame(buildCarryAckFrame(acks(3)))).toMatchObject({ ok: true });
    expect(parseCarryAckFrame({ type: 'carry-ack', acks: [] })).toMatchObject({ ok: false });
    expect(parseCarryAckFrame({ type: 'carry-ack', acks: acks(129) })).toMatchObject({ ok: false, message: expect.stringContaining('128') });
    expect(parseCarryAckFrame({ type: 'carry-ack', acks: acks(1), extra: 1 })).toMatchObject({ ok: false });
  });
});
