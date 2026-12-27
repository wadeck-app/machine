import { describe, expect, it } from 'vitest';
import { ADMIN_ID, NOW, policyBody, policyBodyWithAliases, policyCapBody, policyReadsBody } from '../../test-support/signerBodies.js';
import { POLICY_MAX_VERSION } from '../documents.js';
import { assertBodyForDomain } from './bodies.js';
import { parsePageMessage, type SignPageMessage } from './messages.js';
import { prepareSign } from './prepare.js';

// A body this extension cannot read faithfully is refused with the cause and the fix OF THE EXTENSION ("update the extension"), never with the
// hint of the target ("machine cli update"). Nothing is prepared: no summary, no digest, no popup.

const DOMAIN = 'machine/policy/v1';
const message = (body: unknown): SignPageMessage => ({ v: 1, type: 'sign', domain: DOMAIN, body: body as never, adminKeyId: ADMIN_ID });
const problem = (body: unknown): string => {
  try {
    assertBodyForDomain(DOMAIN, body);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected the body to be refused');
};

describe('a policy body this extension cannot show is refused loudly, with the fix of the extension', () => {
  it('this build reads policy bodies up to version 7', () => {
    expect(POLICY_MAX_VERSION).toBe(7);
  });

  it('a version 8 body: the cause (version 8, reads up to 7) and the fix (update the extension, then sign again)', () => {
    const text = problem({ ...policyBodyWithAliases(), v: 8 });
    expect(text).toBe('this extension cannot show a policy of body version 8 (it reads up to 7): update the extension, then sign again');
    expect(text).not.toMatch(/machine cli update/);
  });

  it('a far version and a version 8 body without aliases say the same', () => {
    expect(problem({ ...policyBody(), v: 8 })).toMatch(/body version 8 \(it reads up to 7\): update the extension, then sign again/);
    expect(problem({ ...policyBody(), v: 99 })).toMatch(/body version 99 \(it reads up to 7\): update the extension, then sign again/);
  });

  it('a version that is not a version at all is the page that is wrong, not the extension that is old', () => {
    for (const v of [0, -1, 1.5, '5', null]) {
      const text = problem({ ...policyBody(), v });
      expect(text, String(v)).toMatch(/not a policy body version/);
      expect(text, String(v)).not.toMatch(/update the extension|machine cli update/);
    }
  });

  it('a v5 body with a field this build does not know: named, with the fix of the extension', () => {
    const text = problem({ ...policyBodyWithAliases(), futureField: [1] });
    expect(text).toMatch(/"futureField"/);
    expect(text).toMatch(/this extension cannot show a policy/);
    expect(text).toMatch(/update the extension, then sign again/);
    expect(text).not.toMatch(/machine cli update/);
  });

  it('a field of an entry this build does not know is refused the same way', () => {
    const body = policyBodyWithAliases();
    (body.defaults as Record<string, unknown>[])[0]!.futureThing = 1;
    const text = problem(body);
    expect(text).toMatch(/"futureThing"/);
    expect(text).toMatch(/update the extension, then sign again/);
  });

  it('an `aliases` field in a body of an older version is a malformed body (not an old extension): the existing reason stays', () => {
    const text = problem({ ...policyBodyWithAliases(), v: 4 });
    expect(text).toMatch(/aliases need body version 5/);
    expect(text).not.toMatch(/update the extension/);
  });

  it('parsePageMessage and prepareSign refuse a v8 body and a v5 body with an unknown field: no summary, no digest', async () => {
    for (const body of [{ ...policyBodyWithAliases(), v: 8 }, { ...policyBodyWithAliases(), futureField: 1 }]) {
      const parsed = parsePageMessage({ v: 1, type: 'sign', domain: DOMAIN, body, adminKeyId: ADMIN_ID });
      expect(parsed).toMatchObject({ ok: false, code: 'bad-body' });
      expect(JSON.stringify(parsed)).toMatch(/update the extension, then sign again/);
      const prepared = await prepareSign(message(body), { now: NOW });
      expect(prepared).toMatchObject({ ok: false, code: 'bad-body' });
      expect('prepared' in prepared).toBe(false);
      expect(JSON.stringify(prepared)).not.toMatch(/digest|machine cli update/);
    }
  });

  it('a valid v5 body is prepared, and the aliases are in the summary that the digest covers', async () => {
    const prepared = await prepareSign(message(policyBodyWithAliases()), { now: NOW });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) {
      return;
    }
    expect(prepared.prepared.summary.text).toContain('<@sbx> = "/usr/bin/sbx"');
    expect(prepared.prepared.summary.text).toContain('expands to: "/usr/bin/sbx list"');
    expect(prepared.prepared.digest).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('a version 6 policy (reads) is shown by this extension', () => {
  it('is accepted, prepared, and a v6 field this build does not know is still refused with the fix of the extension', async () => {
    expect(() => assertBodyForDomain(DOMAIN, policyReadsBody())).not.toThrow();
    const prepared = await prepareSign(message(policyReadsBody()), { now: NOW });
    expect(prepared.ok).toBe(true);
    if (prepared.ok) {
      expect(prepared.prepared.summary.text).toContain('Digest of what was read');
    }
    expect(problem({ ...policyReadsBody(), futureField: 1 })).toMatch(/"futureField".*update the extension, then sign again/);
  });
});

describe('a version 7 policy (the cap of a list) is shown by this extension', () => {
  it('is accepted, and the cap is ON the summary the digest covers (a field that is signed must be on screen)', async () => {
    expect(() => assertBodyForDomain(DOMAIN, policyCapBody())).not.toThrow();
    const prepared = await prepareSign(message(policyCapBody()), { now: NOW });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) {
      return;
    }
    expect(prepared.prepared.summary.text).toContain('Cap of a list: 500 entries');
    const other = await prepareSign(message({ ...policyCapBody(), maxEntriesPerList: 501 }), { now: NOW });
    expect(other.ok && other.prepared.digest).not.toBe(prepared.prepared.digest);
  });

  it('a v7 field this build does not know is still refused with the fix of the extension', () => {
    expect(problem({ ...policyCapBody(), futureField: 1 })).toMatch(/"futureField".*update the extension, then sign again/);
  });
});
