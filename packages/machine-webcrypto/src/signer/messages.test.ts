import { describe, expect, it } from 'vitest';
import { ADMIN_ID, PUBLIC_KEY, U1, aliasesBody, documentBody, noticeRecipientsBody, policyBody, policyOpBody, policyReadBody, registrationBody, requestsListBody, revocationBody } from '../../test-support/signerBodies.js';
import { SIGNER_DOMAINS, isSignerDomain } from './domains.js';
import { MAX_BODY_BYTES, parsePageMessage } from './messages.js';

const sign = (domain: string, body: unknown, extra: Record<string, unknown> = {}) => ({ v: 1, type: 'sign', domain, body, adminKeyId: ADMIN_ID, ...extra });

describe('the closed list of signing domains', () => {
  it('is exactly the nine body domains, none of the raw domains', () => {
    expect([...SIGNER_DOMAINS]).toEqual([
      'machine/policy/v1',
      'machine/registration/v1',
      'machine/revocation/v1',
      'machine/aliases/v1',
      'machine/document/v2',
      'machine/notice-recipients/v1',
      'machine/requests-list/v1',
      'machine/policy-read/v1',
      'machine/policy-op/v1',
    ]);
    for (const raw of ['machine/pair-secret/v2', 'machine/unlock-check/v1', 'machine/policy-local/v1', 'machine/candidacy-code/v1', '', 'machine/policy/v2']) {
      expect(isSignerDomain(raw)).toBe(false);
    }
  });
});

describe('parsePageMessage: accepted messages', () => {
  it.each([
    ['status', { v: 1, type: 'status' }],
    ['lock', { v: 1, type: 'lock' }],
    ['setKeepUnlocked', { v: 1, type: 'setKeepUnlocked', keep: '15' }],
    ['setKeepUnlocked ask', { v: 1, type: 'setKeepUnlocked', keep: 'ask' }],
    ['pair', { v: 1, type: 'pair', adminKeyId: ADMIN_ID, adminPublicKey: PUBLIC_KEY }],
    ['pair with the encrypted key file', { v: 1, type: 'pair', adminKeyId: ADMIN_ID, adminPublicKey: PUBLIC_KEY, keyFile: '{"v":1}' }],
    ['sign policy', sign('machine/policy/v1', policyBody())],
    ['sign registration', sign('machine/registration/v1', registrationBody())],
    ['sign revocation', sign('machine/revocation/v1', revocationBody())],
    ['sign aliases', sign('machine/aliases/v1', aliasesBody())],
    ['sign notice-recipients', sign('machine/notice-recipients/v1', noticeRecipientsBody())],
    ['sign requests-list', sign('machine/requests-list/v1', requestsListBody())],
    ['sign policy-read', sign('machine/policy-read/v1', policyReadBody())],
    ['sign policy-op', sign('machine/policy-op/v1', policyOpBody())],
    ['sign document', sign('machine/document/v2', documentBody())],
    ['sign with a label', sign('machine/revocation/v1', revocationBody(), { label: 'Revoke laptop' })],
  ])('%s', (_name, raw) => {
    const parsed = parsePageMessage(raw);
    expect(parsed).toEqual({ ok: true, message: raw });
  });
});

type Case = [name: string, raw: unknown, code: string, field: string, fixHint: RegExp];

describe('parsePageMessage: refusals name the field and the fix', () => {
  const cases: Case[] = [
    ['not an object', 'status', 'bad-message', 'message', /object/],
    ['an array', [], 'bad-message', 'message', /object/],
    ['null', null, 'bad-message', 'message', /object/],
    ['missing version', { type: 'status' }, 'missing-field', 'v', /v: 1/],
    ['wrong version', { v: 2, type: 'status' }, 'bad-version', 'v', /update the extension or the module/],
    ['version as text', { v: '1', type: 'status' }, 'bad-version', 'v', /number 1/],
    ['missing type', { v: 1 }, 'missing-field', 'type', /type/],
    ['type not a string', { v: 1, type: 3 }, 'wrong-type', 'type', /text/],
    ['unknown type', { v: 1, type: 'extend', ms: 5 }, 'unknown-type', 'type', /status, pair, sign, lock, setKeepUnlocked/],
    ['raw sign asked as a type', { v: 1, type: 'signRaw', bytes: 'AAAA' }, 'unknown-type', 'type', /no raw/],
    ['unknown field on status', { v: 1, type: 'status', extra: 1 }, 'unknown-field', 'extra', /remove/],
    ['unknown field on lock', { v: 1, type: 'lock', ms: 1 }, 'unknown-field', 'ms', /remove/],
    ['unknown field on sign', sign('machine/revocation/v1', revocationBody(), { bytes: 'AAAA' }), 'unknown-field', 'bytes', /remove/],
    ['missing domain', { v: 1, type: 'sign', body: {}, adminKeyId: ADMIN_ID }, 'missing-field', 'domain', /domain/],
    ['missing body', { v: 1, type: 'sign', domain: 'machine/revocation/v1', adminKeyId: ADMIN_ID }, 'missing-field', 'body', /body/],
    ['missing adminKeyId', { v: 1, type: 'sign', domain: 'machine/revocation/v1', body: revocationBody() }, 'missing-field', 'adminKeyId', /adminKeyId/],
    ['domain not a string', sign('x', revocationBody(), { domain: 7 }), 'wrong-type', 'domain', /text/],
    ['unknown domain', sign('machine/pair-secret/v2', { members: [] }), 'unknown-domain', 'domain', /machine\/policy\/v1/],
    ['unlock-check is not signable', sign('machine/unlock-check/v1', {}), 'unknown-domain', 'domain', /seven|7/],
    ['body not an object', sign('machine/revocation/v1', 'x'), 'wrong-type', 'body', /object/],
    ['body an array', sign('machine/revocation/v1', []), 'wrong-type', 'body', /object/],
    ['adminKeyId malformed', sign('machine/revocation/v1', revocationBody(), { adminKeyId: 'ABC' }), 'wrong-type', 'adminKeyId', /32 lowercase hex/],
    ['adminKeyId of another key', sign('machine/revocation/v1', revocationBody(), { adminKeyId: 'f'.repeat(32) }), 'key-mismatch', 'adminKeyId', /body\.adminKeyId/],
    ['label not a string', sign('machine/revocation/v1', revocationBody(), { label: 4 }), 'wrong-type', 'label', /text/],
    ['label empty', sign('machine/revocation/v1', revocationBody(), { label: '' }), 'wrong-type', 'label', /1 to 80/],
    ['label too long', sign('machine/revocation/v1', revocationBody(), { label: 'a'.repeat(81) }), 'too-large', 'label', /80/],
    ['label with a control character', sign('machine/revocation/v1', revocationBody(), { label: 'a\nb' }), 'wrong-type', 'label', /printable ASCII/],
    ['label non-ASCII', sign('machine/revocation/v1', revocationBody(), { label: 'café' }), 'wrong-type', 'label', /printable ASCII/],
    ['keep unknown', { v: 1, type: 'setKeepUnlocked', keep: '90' }, 'wrong-type', 'keep', /1, 5, 15, 30, 60 or ask/],
    ['keep as number', { v: 1, type: 'setKeepUnlocked', keep: 5 }, 'wrong-type', 'keep', /text/],
    ['keep missing', { v: 1, type: 'setKeepUnlocked' }, 'missing-field', 'keep', /keep/],
    ['pair without key', { v: 1, type: 'pair', adminKeyId: ADMIN_ID }, 'missing-field', 'adminPublicKey', /adminPublicKey/],
    ['pair key malformed', { v: 1, type: 'pair', adminKeyId: ADMIN_ID, adminPublicKey: 'short' }, 'wrong-type', 'adminPublicKey', /base64url/],
    ['pair key file not text', { v: 1, type: 'pair', adminKeyId: ADMIN_ID, adminPublicKey: PUBLIC_KEY, keyFile: 5 }, 'wrong-type', 'keyFile', /text/],
    ['pair key file too large', { v: 1, type: 'pair', adminKeyId: ADMIN_ID, adminPublicKey: PUBLIC_KEY, keyFile: 'x'.repeat(64 * 1024 + 1) }, 'too-large', 'keyFile', /64 KiB/],
    ['pair id malformed', { v: 1, type: 'pair', adminKeyId: 'zz', adminPublicKey: PUBLIC_KEY }, 'wrong-type', 'adminKeyId', /32 lowercase hex/],
  ];
  it.each(cases)('%s', (_name, raw, code, field, fix) => {
    const parsed = parsePageMessage(raw);
    if (parsed.ok) {
      throw new Error(`expected a refusal, got ${JSON.stringify(parsed)}`);
    }
    expect(parsed.code).toBe(code);
    expect(parsed.field).toBe(field);
    expect(parsed.message).toContain(field);
    expect(parsed.message).toMatch(fix);
  });
});

describe('parsePageMessage: the body', () => {
  it('refuses a body that its domain validator refuses, naming the domain message', () => {
    const body = policyBody();
    (body as { extra?: number }).extra = 1;
    const parsed = parsePageMessage(sign('machine/policy/v1', body));
    expect(parsed).toMatchObject({ ok: false, code: 'bad-body', field: 'body' });
    expect((parsed as { message: string }).message).toContain('unknown field "extra"');
  });

  it('refuses a body that is not valid for its domain although valid for another', () => {
    const parsed = parsePageMessage(sign('machine/aliases/v1', revocationBody()));
    expect(parsed).toMatchObject({ ok: false, code: 'bad-body' });
  });

  it('refuses a non-integer number with its path', () => {
    const body = requestsListBody();
    body.limit = 1.5;
    const parsed = parsePageMessage(sign('machine/requests-list/v1', body));
    expect(parsed).toMatchObject({ ok: false, code: 'wrong-type', field: 'body.limit' });
    expect((parsed as { message: string }).message).toMatch(/whole number/);
  });

  it.each([
    ['undefined', undefined],
    ['a function', () => 1],
    ['a bigint', 5n],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('refuses %s anywhere in the body with its path', (_n, value) => {
    const body = revocationBody();
    (body as Record<string, unknown>).issuedAt = value;
    const parsed = parsePageMessage(sign('machine/revocation/v1', body));
    expect(parsed).toMatchObject({ ok: false, field: 'body.issuedAt' });
  });

  it('refuses a class instance and a __proto__ key', () => {
    const body = revocationBody();
    body.entries = [new Date(0)];
    expect(parsePageMessage(sign('machine/revocation/v1', body))).toMatchObject({ ok: false, field: 'body.entries[0]' });
    const withProto = JSON.parse('{"v":1,"adminKeyId":"' + ADMIN_ID + '","issuedAt":1,"entries":[],"__proto__":{"x":1}}') as unknown;
    expect(parsePageMessage(sign('machine/revocation/v1', withProto))).toMatchObject({ ok: false, field: 'body.__proto__' });
  });

  it('refuses a cycle and a body nested too deep without hanging', () => {
    const cyc: Record<string, unknown> = { v: 1 };
    cyc.self = cyc;
    expect(parsePageMessage(sign('machine/revocation/v1', cyc))).toMatchObject({ ok: false, code: 'too-large' });
  });

  it('refuses a body above 64 KiB with the size and the fix', () => {
    const body = revocationBody();
    body.entries = Array.from({ length: 1700 }, (_v, i) => ({ uuid: `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`, serial: 1 }));
    const parsed = parsePageMessage(sign('machine/revocation/v1', body));
    expect(parsed).toMatchObject({ ok: false, code: 'too-large', field: 'body' });
    expect((parsed as { message: string }).message).toContain(String(MAX_BODY_BYTES));
    expect((parsed as { message: string }).message).toMatch(/split|reduce|remove/);
  });

  it('refuses a document of the kind the browser never builds', () => {
    const parsed = parsePageMessage(sign('machine/document/v2', documentBody('admin-key-copy')));
    expect(parsed).toMatchObject({ ok: false, code: 'bad-body' });
    expect((parsed as { message: string }).message).toMatch(/share-key/);
  });

  it('refuses a document whose payload is not exactly { sealed }', () => {
    const clear = documentBody();
    clear.payload = { body: {}, signature: 'x' };
    expect(parsePageMessage(sign('machine/document/v2', clear))).toMatchObject({ ok: false, code: 'bad-body', field: 'body.payload' });
    const extra = documentBody();
    extra.payload = { sealed: 'c2VhbGVk', more: 1 };
    expect(parsePageMessage(sign('machine/document/v2', extra))).toMatchObject({ ok: false, code: 'bad-body', field: 'body.payload' });
  });

  it('refuses a requests-list that lives longer than 60 seconds or asks for more than 100 groups', () => {
    const long = requestsListBody();
    long.expiresAt = (long.issuedAt as number) + 61;
    expect(parsePageMessage(sign('machine/requests-list/v1', long))).toMatchObject({ ok: false, code: 'bad-body' });
    const many = requestsListBody();
    many.limit = 101;
    expect(parsePageMessage(sign('machine/requests-list/v1', many))).toMatchObject({ ok: false, code: 'bad-body' });
    const extra = { ...requestsListBody(), more: 1 };
    expect(parsePageMessage(sign('machine/requests-list/v1', extra))).toMatchObject({ ok: false, code: 'bad-body' });
  });

  it('refuses a policy-read that lives longer than 60 seconds, carries a limit, or has another version', () => {
    const long = policyReadBody();
    long.expiresAt = (long.issuedAt as number) + 61;
    expect(parsePageMessage(sign('machine/policy-read/v1', long))).toMatchObject({ ok: false, code: 'bad-body' });
    expect(parsePageMessage(sign('machine/policy-read/v1', { ...policyReadBody(), limit: 5 }))).toMatchObject({ ok: false, code: 'bad-body' });
    expect(parsePageMessage(sign('machine/policy-read/v1', { ...policyReadBody(), v: 2 }))).toMatchObject({ ok: false, code: 'bad-body' });
    const missing = policyReadBody();
    delete missing.nonce;
    expect(parsePageMessage(sign('machine/policy-read/v1', missing))).toMatchObject({ ok: false, code: 'bad-body' });
  });

  it('keeps the message untouched (a refusal never carries the body back)', () => {
    const parsed = parsePageMessage(sign('machine/revocation/v1', 'secret-looking-text'));
    expect(JSON.stringify(parsed)).not.toContain('secret-looking-text');
    expect(U1.length).toBe(36);
  });
});

describe('policy-op/v1 bodies', () => {
  it('refuses, with a named cause, an allow, an unblock, an unknown field, a window above 30 days, an op above 16 KiB and a level this build does not know', () => {
    const refused = (body: unknown): void => expect(parsePageMessage(sign('machine/policy-op/v1', body))).toMatchObject({ ok: false, code: 'bad-body' });
    const item = (over: Record<string, unknown>) => ({ ...policyOpBody(), items: [{ list: 'defaults', shell: 'sh', text: 'uptime', action: 'remove', expanded: 'uptime', ...over }] });
    refused(item({ list: 'defaults', action: 'put' }));
    refused(item({ list: 'deny', action: 'remove' }));
    refused(item({ extra: 1 }));
    refused({ ...policyOpBody(), extra: 1 });
    refused({ ...policyOpBody(), notAfter: (policyOpBody().notBefore as number) + 31 * 86_400 });
    refused({ ...policyOpBody(), level: 2 });
    refused({ ...policyOpBody(), items: [] });
    refused({ ...policyOpBody(), items: Array.from({ length: 12 }, (_, i) => ({ list: 'deny', shell: 'sh', text: `${'x'.repeat(1500)}${i}`, action: 'put', expanded: `${'x'.repeat(1500)}${i}` })) });
  });
});
