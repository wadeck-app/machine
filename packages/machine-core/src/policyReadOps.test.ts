import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { buildPolicyOp, signPolicyOp, type OpItem, type SignedPolicyOp } from './policyOp.js';
import { buildPolicyReadAnswer, newPolicyRead, parsePolicyReadAnswer, signPolicyRead, verifyFetchedBase, verifyPolicyRead } from './policyRead.js';
import { buildPolicyReadPage, buildPolicyReadUnusable, readsFromFetched, verifyFetchedOps } from './policyReadOps.js';
import { signPolicy, type PolicyBody } from './policy.js';

// `policy-read` extended with the retained restrictions (policy-deltas-candidate.md 2.3, 3.2; decisions 52 to 58): request body v 2 with a cursor, answer `ops`.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const NOW = 1_800_000_000;
const admin = generateSigningKeyPair();
const adminKeyId = keyId(admin.publicKey);
const item: OpItem = { list: 'defaults', shell: 'sh', text: 'x', action: 'remove', expanded: 'x' };
const op = (n: number, target = B): SignedPolicyOp => signPolicyOp(buildPolicyOp({ target, adminKeyId, signer: A, now: NOW, items: [item], id: String(n).padStart(22, '0') }), admin.privateKeyPkcs8);
const policyBody: PolicyBody = { v: 1, target: B, version: 3, baseVersion: 2, adminKeyId, issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 1000, defaults: [{ shell: 'sh', command: 'x' }], peers: {} };
const document = signPolicy(policyBody, admin.privateKeyPkcs8);
const line = { mode: 'admin' as const, version: 3, highestSeen: 3, document };
const ctx = { adminPublicKey: admin.publicKey, targetUuid: B, targetName: 'mac-m2' };

describe('request v2 (cursor)', () => {
  it('a v1 request is unchanged: 7 keys, no cursor', () => {
    const body = newPolicyRead({ source: A, target: B, now: NOW });
    expect(body.v).toBe(1);
    expect(Object.keys(body)).toHaveLength(7);
  });
  it('a v2 request carries the cursor and verifies under the same domain', () => {
    const body = newPolicyRead({ source: A, target: B, now: NOW, ops: { cursor: 4 } });
    expect(body).toMatchObject({ v: 2, cursor: 4 });
    const r = verifyPolicyRead(signPolicyRead(body, admin.privateKeyPkcs8), { adminPublicKey: admin.publicKey, selfUuid: B, peerUuid: A, now: NOW });
    expect(r).toMatchObject({ ok: true });
  });
  it.each([
    ['a negative cursor', { cursor: -1 }],
    ['a fractional cursor', { cursor: 1.5 }],
    ['a missing cursor', { cursor: undefined }],
    ['a v1 body that carries a cursor', { v: 1, cursor: 0 }],
    ['an unknown version', { v: 3 }],
  ])('refuses %s as malformed', (_n, over) => {
    const body = { ...newPolicyRead({ source: A, target: B, now: NOW, ops: { cursor: 0 } }), ...over };
    // Not signable (the canonicalizer refuses the value), so the shape check is shown on an unsigned document: it runs before the signature.
    const r = verifyPolicyRead({ body, signature: 'x' }, { adminPublicKey: admin.publicKey, selfUuid: B, peerUuid: A, now: NOW });
    expect(r).toMatchObject({ ok: false, reason: 'malformed' });
  });
});

describe('answer pages', () => {
  const ops = Array.from({ length: 5 }, (_, i) => op(i + 1));
  const base = { id: '5e5d1e2f-3a4b-4c6d-8e7f-abcdef012345', now: NOW, maxBytes: 1_000_000, line, ops: { state: 'ok' as const, opsLevel: 1, gen: 7, retained: ops } };

  it('one page holds everything that fits and carries the document, the level, the generation and the total', () => {
    const answer = buildPolicyReadPage({ ...base, cursor: 0 });
    expect(answer.document).toEqual(document);
    expect(answer.ops).toMatchObject({ state: 'ok', opsLevel: 1, gen: 7, total: 5, cursor: 0 });
    expect(answer.ops?.retained.map((o) => o.body.id)).toEqual(ops.map((o) => o.body.id));
    expect(answer.ops?.next).toBeUndefined();
  });
  it('pages by the byte budget: every page fits, the cursor chain covers the list once, only page 0 carries the document', () => {
    const one = Buffer.byteLength(JSON.stringify(ops[0]));
    const fixed = Buffer.byteLength(JSON.stringify(buildPolicyReadPage({ ...base, ops: { ...base.ops, retained: [] }, cursor: 0 })));
    const maxBytes = fixed + one * 2 + 10;
    const seen: string[] = [];
    let cursor: number | undefined = 0;
    let pages = 0;
    while (cursor !== undefined) {
      const page = buildPolicyReadPage({ ...base, maxBytes: cursor === 0 ? maxBytes : maxBytes, cursor });
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(maxBytes);
      expect(page.document !== undefined).toBe(cursor === 0);
      seen.push(...(page.ops?.retained.map((o) => o.body.id) ?? []));
      cursor = page.ops?.next;
      pages++;
    }
    expect(seen).toEqual(ops.map((o) => o.body.id));
    expect(pages).toBeGreaterThan(1);
  });
  it('a cursor beyond the list is an error that names the sizes', () => {
    expect(() => buildPolicyReadPage({ ...base, cursor: 9 })).toThrow(/cursor 9.*5 retained/);
  });
  it('one op that cannot fit the frame is an error that names the size and the fix', () => {
    expect(() => buildPolicyReadPage({ ...base, maxBytes: 600, cursor: 0 })).toThrow(/does not fit the frame limit of 600 bytes/);
  });
  it('the old-layout state carries no ops', () => {
    const answer = buildPolicyReadPage({ ...base, ops: { state: 'old-layout', opsLevel: 1, gen: 0, retained: [] }, cursor: 0 });
    expect(answer.ops).toMatchObject({ state: 'old-layout', total: 0, retained: [] });
  });
});

describe('unusable store states', () => {
  it('a damaged store answers its cause, the floor and the reset token; no document, version 0', () => {
    const a = buildPolicyReadUnusable({ id: B, now: NOW, mode: 'admin', state: 'damaged', opsLevel: 1, floor: 9, message: 'policy-store.0000000002.json is damaged: reset', reset: { token: 'T'.repeat(22), fileDigest: 'd'.repeat(64), resetBase: 9 } }, 1_000_000);
    expect(a).toMatchObject({ version: 0, highestSeen: 9, ops: { state: 'damaged', floor: 9, reset: { resetBase: 9 } } });
    expect(a.document).toBeUndefined();
  });
  it('verifyFetchedBase refuses to build on an unusable store and says the cause and the fix', () => {
    const a = buildPolicyReadUnusable({ id: B, now: NOW, mode: 'admin', state: 'rolled-back', opsLevel: 1, floor: 9, message: 'the newest generation is missing' }, 1_000_000);
    const r = verifyFetchedBase(a, { adminPublicKey: admin.publicKey, targetUuid: B, targetName: 'mac-m2', now: NOW });
    expect(r).toMatchObject({ ok: false, reason: 'store-unusable' });
    expect(r.ok ? '' : r.message).toMatch(/mac-m2.*rolled-back.*the newest generation is missing.*Nothing was signed/);
  });
  it('a reset token only comes with a damaged store', () => {
    expect(() => buildPolicyReadUnusable({ id: B, now: NOW, mode: 'admin', state: 'missing', opsLevel: 1, floor: 1, message: 'm', reset: { token: 'T'.repeat(22), fileDigest: 'd'.repeat(64), resetBase: 1 } }, 1_000_000)).toThrow(/damaged/);
  });
});

describe('parse', () => {
  const ops = [op(1), op(2)];
  const page = () => buildPolicyReadPage({ id: B, now: NOW, maxBytes: 1_000_000, line, ops: { state: 'ok', opsLevel: 1, gen: 2, retained: ops }, cursor: 0 });
  const parse = (raw: unknown) => parsePolicyReadAnswer(JSON.parse(JSON.stringify(raw)), B, { ops: true });

  it('round-trips a page', () => {
    expect(parse(page())).toEqual({ ok: true, answer: page() });
  });
  it('an `ops` section in the answer to a v1 request is an incompatible version', () => {
    const r = parsePolicyReadAnswer(JSON.parse(JSON.stringify(page())), B);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.message).toMatch(/unknown field "ops"/);
  });
  it('an answer to a v2 request without `ops` (admin mode) is refused', () => {
    const { ops: _ops, ...rest } = page();
    expect(parse(rest).ok).toBe(false);
  });
  it('a local-mode answer needs no ops', () => {
    expect(parse({ type: 'policy-read', id: B, now: NOW, mode: 'local', version: 0, highestSeen: 0 }).ok).toBe(true);
  });
  it.each([
    ['unsorted ops', (a: any) => ({ ...a, ops: { ...a.ops, retained: [a.ops.retained[1], a.ops.retained[0]] } })],
    ['a total below the page', (a: any) => ({ ...a, ops: { ...a.ops, total: 1 } })],
    ['a next that does not continue the page', (a: any) => ({ ...a, ops: { ...a.ops, total: 9, next: 5 } })],
    ['no next although more remain', (a: any) => ({ ...a, ops: { ...a.ops, total: 9 } })],
    ['an unknown ops field', (a: any) => ({ ...a, ops: { ...a.ops, extra: 1 } })],
    ['a bad state', (a: any) => ({ ...a, ops: { ...a.ops, state: 'fine' } })],
    ['a document on a later page', (a: any) => ({ ...a, ops: { ...a.ops, cursor: 1, total: 3 } })],
    ['ops in an unusable state', (a: any) => ({ ...a, ops: { ...a.ops, state: 'damaged', message: 'm', floor: 1 } })],
    ['a reset token with an ok store', (a: any) => ({ ...a, ops: { ...a.ops, reset: { token: 'T'.repeat(22), fileDigest: 'd'.repeat(64), resetBase: 1 } } })],
    ['an op that is not an object', (a: any) => ({ ...a, ops: { ...a.ops, retained: ['x'] , total: 1 } })],
  ])('refuses %s as an incompatible peer', (_n, mutate) => {
    const r = parse(mutate(page()));
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.message).toMatch(/incompatible version/);
  });
});

describe('verifyFetchedOps (the admin side: everything is checked again)', () => {
  const ops = [op(1), op(2), op(3)];
  const pages = (size = 2) => {
    const out = [];
    let cursor: number | undefined = 0;
    while (cursor !== undefined) {
      const p: ReturnType<typeof buildPolicyReadPage> = buildPolicyReadPage({ id: B, now: NOW, maxBytes: 1_000_000, line, ops: { state: 'ok', opsLevel: 1, gen: 4, retained: ops }, cursor });
      // Force small pages for the test by cutting the list.
      const cut: ReturnType<typeof buildPolicyReadPage> = { ...p, ops: { ...p.ops!, retained: ops.slice(cursor, cursor + size), ...(cursor + size < ops.length ? { next: cursor + size } : {}) } };
      out.push(cut);
      cursor = cut.ops?.next;
    }
    return out;
  };

  it('accepts a complete, signed, consistent set and gives the ops in id order with their level and generation', () => {
    const r = verifyFetchedOps(pages(), ctx);
    expect(r).toMatchObject({ ok: true, gen: 4, opsLevel: 1 });
    expect(r.ok && r.retained.map((o) => o.body.id)).toEqual(ops.map((o) => o.body.id));
  });
  it('an old-layout target gives no ops', () => {
    const p = buildPolicyReadPage({ id: B, now: NOW, maxBytes: 1_000_000, line, ops: { state: 'old-layout', opsLevel: 1, gen: 0, retained: [] }, cursor: 0 });
    expect(verifyFetchedOps([p], ctx)).toMatchObject({ ok: true, retained: [], gen: 0 });
  });
  it('a forged op (another key) is refused naming its id', () => {
    const other = generateSigningKeyPair();
    const forged = signPolicyOp(buildPolicyOp({ target: B, adminKeyId, signer: A, now: NOW, items: [item], id: String(2).padStart(22, '0') }), other.privateKeyPkcs8);
    const ps = pages(3);
    (ps[0]!.ops!.retained as SignedPolicyOp[])[1] = forged;
    const r = verifyFetchedOps(ps, ctx);
    expect(r).toMatchObject({ ok: false, reason: 'ops-invalid' });
    expect(r.ok ? '' : r.message).toMatch(/0{21}2.*bad-signature.*Nothing was signed/);
  });
  it('an op written for another machine is refused', () => {
    const ps = pages(3);
    (ps[0]!.ops!.retained as SignedPolicyOp[])[0] = op(1, A);
    expect(verifyFetchedOps(ps, ctx)).toMatchObject({ ok: false, reason: 'ops-invalid' });
  });
  it('a store that changed between two pages (another generation) says read again', () => {
    const ps = pages();
    ps[1] = { ...ps[1]!, ops: { ...ps[1]!.ops!, gen: 5 } };
    const r = verifyFetchedOps(ps, ctx);
    expect(r).toMatchObject({ ok: false, reason: 'ops-inconsistent' });
    expect(r.ok ? '' : r.message).toMatch(/changed while it was read.*machine admin policy refresh mac-m2/);
  });
  it('a missing last page is refused (the total is not reached)', () => {
    expect(verifyFetchedOps(pages().slice(0, 1), ctx)).toMatchObject({ ok: false, reason: 'ops-inconsistent' });
  });
  it('a page out of order is refused', () => {
    expect(verifyFetchedOps(pages().reverse(), ctx)).toMatchObject({ ok: false, reason: 'ops-inconsistent' });
  });
  it('an answer with no ops section (a v1 answer) is refused here, not read as "no restrictions"', () => {
    const v1 = buildPolicyReadAnswer({ id: B, now: NOW, ...line }, 1_000_000);
    expect(verifyFetchedOps([v1], ctx)).toMatchObject({ ok: false, reason: 'ops-inconsistent' });
  });
  it('an unusable state is not an op list', () => {
    const a = buildPolicyReadUnusable({ id: B, now: NOW, mode: 'admin', state: 'missing', opsLevel: 1, floor: 1, message: 'm' }, 1_000_000);
    expect(verifyFetchedOps([a], ctx)).toMatchObject({ ok: false, reason: 'ops-inconsistent' });
  });
});

describe('readsFromFetched (the only way from a read to `reads`)', () => {
  it('names the retained ops of the verified read', () => {
    const ops = [op(1), op(2)];
    const p = buildPolicyReadPage({ id: B, now: NOW, maxBytes: 1_000_000, line, ops: { state: 'ok', opsLevel: 1, gen: 1, retained: ops }, cursor: 0 });
    const fetched = verifyFetchedOps([p], ctx);
    if (!fetched.ok) {
      throw new Error(fetched.message);
    }
    expect(readsFromFetched(fetched)?.named).toEqual(ops.map((o) => o.body.id));
  });
  it('no retained op: no reads', () => {
    const p = buildPolicyReadPage({ id: B, now: NOW, maxBytes: 1_000_000, line, ops: { state: 'ok', opsLevel: 1, gen: 1, retained: [] }, cursor: 0 });
    const fetched = verifyFetchedOps([p], ctx);
    if (!fetched.ok) {
      throw new Error(fetched.message);
    }
    expect(readsFromFetched(fetched)).toBeUndefined();
  });
});
