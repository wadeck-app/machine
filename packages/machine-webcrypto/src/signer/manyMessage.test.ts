import { describe, expect, it } from 'vitest';
import { ADMIN_ID, PUBLIC_KEY, U1, U2, noticeRecipientsBody, policyBody, revocationBody } from '../../test-support/signerBodies.js';
import { MAX_MANY_ITEMS, MESSAGE_TYPES, SIGNER_PROTOCOL_VERSION_MANY, parsePageMessage } from './messages.js';

const many = (items: unknown, extra: Record<string, unknown> = {}) => ({ v: 2, type: 'sign-many', adminKeyId: ADMIN_ID, items, ...extra });
const signPolicy = { kind: 'sign', domain: 'machine/policy/v1', body: policyBody() };
const sealPolicy = { kind: 'seal', docKind: 'policy', of: 0, to: U1, recipientIdentityPublicKey: PUBLIC_KEY };
const SIG = 'A'.repeat(86);

describe('sign-many: protocol 2', () => {
  it('is a message type and speaks version 2 only', () => {
    expect(MESSAGE_TYPES).toContain('sign-many');
    expect(SIGNER_PROTOCOL_VERSION_MANY).toBe(2);
    const r = parsePageMessage({ ...many([signPolicy]), v: 1 });
    expect(r).toMatchObject({ ok: false, code: 'bad-version', field: 'v' });
    if (!r.ok) {
      expect(r.message).toMatch(/sign-many.*2/);
    }
  });

  it('keeps v1 for every other type, and refuses v2 for them', () => {
    expect(parsePageMessage({ v: 2, type: 'status' })).toMatchObject({ ok: false, code: 'bad-version' });
    expect(parsePageMessage({ v: 1, type: 'sign', domain: 'machine/revocation/v1', body: revocationBody(), adminKeyId: ADMIN_ID })).toMatchObject({ ok: true });
  });

  it('accepts signatures and seals of an earlier signature, and a stored signed notice list', () => {
    const list = { kind: 'sign', domain: 'machine/notice-recipients/v1', body: noticeRecipientsBody() };
    const stored = { kind: 'seal', docKind: 'notice-recipients', signed: { body: noticeRecipientsBody(), signature: SIG }, to: U1, recipientIdentityPublicKey: PUBLIC_KEY };
    const raw = many([signPolicy, sealPolicy, list, { kind: 'seal', docKind: 'notice-recipients', of: 2, to: U1, recipientIdentityPublicKey: PUBLIC_KEY }, stored], { label: 'Allow on box' });
    expect(parsePageMessage(raw)).toEqual({ ok: true, message: raw });
  });

  it.each([
    ['no item', many([]), 'missing-field', 'items'],
    ['items not a list', many('x'), 'wrong-type', 'items'],
    ['too many items', many(Array.from({ length: MAX_MANY_ITEMS + 1 }, () => signPolicy)), 'too-large', 'items'],
    ['unknown item kind', many([{ kind: 'raw', bytes: 'AAAA' }]), 'wrong-type', 'items[0].kind'],
    ['unknown field in a sign item', many([{ ...signPolicy, extra: 1 }]), 'unknown-field', 'items[0].extra'],
    ['bad body of a sign item', many([{ kind: 'sign', domain: 'machine/revocation/v1', body: {} }]), 'bad-body', 'items[0].body'],
    ['unknown domain', many([{ kind: 'sign', domain: 'machine/pair-secret/v2', body: {} }]), 'unknown-domain', 'items[0].domain'],
    ['body names another admin key', many([{ ...signPolicy, body: { ...policyBody(), adminKeyId: 'f'.repeat(32) } }]), 'key-mismatch', 'items[0].adminKeyId'],
    ['seal of a later item', many([sealPolicy, signPolicy]), 'bad-body', 'items[0].of'],
    ['seal of itself', many([signPolicy, { ...sealPolicy, of: 1 }]), 'bad-body', 'items[1].of'],
    ['seal of a revocation as a policy', many([{ kind: 'sign', domain: 'machine/revocation/v1', body: revocationBody() }, sealPolicy]), 'bad-body', 'items[1].of'],
    ['seal of a policy addressed to another machine', many([signPolicy, { ...sealPolicy, to: U2 }]), 'bad-body', 'items[1].to'],
    ['seal with both of and signed', many([signPolicy, { ...sealPolicy, signed: { body: noticeRecipientsBody(), signature: SIG } }]), 'unknown-field', 'items[1].signed'],
    ['seal with neither', many([signPolicy, { kind: 'seal', docKind: 'policy', to: U1, recipientIdentityPublicKey: PUBLIC_KEY }]), 'missing-field', 'items[1]'],
    ['seal of a stored policy', many([{ kind: 'seal', docKind: 'policy', signed: { body: policyBody(), signature: SIG }, to: U1, recipientIdentityPublicKey: PUBLIC_KEY }]), 'bad-body', 'items[0].docKind'],
    ['unknown docKind', many([signPolicy, { ...sealPolicy, docKind: 'peer' }]), 'wrong-type', 'items[1].docKind'],
    ['bad recipient key', many([signPolicy, { ...sealPolicy, recipientIdentityPublicKey: 'short' }]), 'wrong-type', 'items[1].recipientIdentityPublicKey'],
    ['bad uuid', many([signPolicy, { ...sealPolicy, to: 'x' }]), 'wrong-type', 'items[1].to'],
    ['stored list with a bad signature', many([{ kind: 'seal', docKind: 'notice-recipients', signed: { body: noticeRecipientsBody(), signature: 'x' }, to: U1, recipientIdentityPublicKey: PUBLIC_KEY }]), 'wrong-type', 'items[0].signed.signature'],
    ['bad label', many([signPolicy], { label: '' }), 'wrong-type', 'label'],
    ['unknown field', many([signPolicy], { extra: 1 }), 'unknown-field', 'extra'],
    ['bad admin key id', many([signPolicy], { adminKeyId: 'x' }), 'wrong-type', 'adminKeyId'],
  ])('refuses %s with the field', (_name, raw, code, field) => {
    const r = parsePageMessage(raw);
    expect(r).toMatchObject({ ok: false, code, field });
    if (!r.ok) {
      expect(r.message.length).toBeGreaterThan(20);
    }
  });

  it('refuses a message above the total size, telling to split it', () => {
    const big = { ...signPolicy, body: { ...policyBody(), defaults: Array.from({ length: 600 }, (_, i) => ({ shell: 'bash', command: `orch ${'x'.repeat(100)} ${i}` })) } };
    const r = parsePageMessage(many(Array.from({ length: 50 }, () => big)));
    expect(r).toMatchObject({ ok: false });
  });
});
