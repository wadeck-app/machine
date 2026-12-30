import { describe, expect, it } from 'vitest';
import { aliasesBody, documentBody, NOW, policyBody, policyOpBody, policyReadBody, requestsListBody, revocationBody, noticeRecipientsBody, U1 } from '@wadeck-app/machine-webcrypto/test-support/signerBodies.js';
import { fakeKeyKit, manualClock, memoryStorage } from '../test-support/fakes.js';
import { CLOCK_BOUND_DOMAINS } from '@wadeck-app/machine-webcrypto';
import { BOUNDED_DOMAIN_NAMES, MAX_ISSUED_AT_AHEAD_SECONDS, MAX_ISSUED_AT_BEHIND_SECONDS } from './clockBound.js';
import { createSignerCore } from './signerCore.js';
import { EMPTY_STATE, type StoredState } from './storedState.js';

// The extension bounds the timestamps of the bodies it signs against ITS OWN clock (convergent-policy-model.md section 7): the winner of a policy write is decided by the
// signed `issuedAt`, so a page with a wrong clock must not get a far-future (or far-past) body signed. The extension clock is manual here and starts at NOW.

const ORIGIN = 'http://localhost:5173';
const page = { origin: ORIGIN, frameId: 0 };
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
const DAY = 86_400;
const POLICY = 'machine/policy/v1';
const POLICY_OP = 'machine/policy-op/v1';

async function setup() {
  const kit = await fakeKeyKit();
  const clock = manualClock();
  const state: StoredState = { ...EMPTY_STATE, paired: true, keyId: kit.keyId, publicKey: kit.publicKey, origins: [ORIGIN], keyFile: kit.keyFile, keep: '5' };
  const core = createSignerCore({ clock, storage: memoryStorage(state), unlockKey: kit.unlockKey, requestAttention: () => {}, extVersion: '0.1.0', newId: () => 'req-1' });
  const withKey = (body: Record<string, unknown>) => ('adminKeyId' in body ? { ...body, adminKeyId: kit.keyId } : body);
  /** Sends a sign message: the refusal when there is one, 'opened' when the popup got a request (which is then refused so nothing stays pending). */
  async function outcome(domain: string, body: Record<string, unknown>): Promise<unknown> {
    const reply = core.handleExternal(page, { v: 1, type: 'sign', domain, body: withKey(body), adminKeyId: kit.keyId });
    for (let i = 0; i < 200; i++) {
      const v = await core.view();
      if (v.pending !== null) {
        await core.refuse(v.pending.id);
        await reply;
        return 'opened';
      }
      const raced = await Promise.race([reply, settle().then(() => undefined)]);
      if (raced !== undefined) {
        return raced;
      }
    }
    throw new Error('neither a refusal nor a request after 200 turns');
  }
  async function outcomeMany(items: unknown[]): Promise<unknown> {
    const reply = core.handleExternal(page, { v: 2, type: 'sign-many', adminKeyId: kit.keyId, items });
    for (let i = 0; i < 200; i++) {
      const v = await core.view();
      if (v.pending !== null) {
        await core.refuse(v.pending.id);
        await reply;
        return 'opened';
      }
      const raced = await Promise.race([reply, settle().then(() => undefined)]);
      if (raced !== undefined) {
        return raced;
      }
    }
    throw new Error('neither a refusal nor a request after 200 turns');
  }
  return { kit, clock, core, outcome, outcomeMany, withKey };
}

const policyAt = (issuedAt: number, notBefore = issuedAt): Record<string, unknown> => ({ ...policyBody(), issuedAt, notBefore, notAfter: issuedAt + 30 * DAY });
const opAt = (issuedAt: number, notBefore = issuedAt): Record<string, unknown> => ({ ...policyOpBody(), issuedAt, notBefore, notAfter: notBefore + 3 * DAY });

describe('the extension bounds issuedAt against its own clock', () => {
  it('(a) a policy-op or a policy dated 29 days ahead is refused (clock-ahead)', async () => {
    const s = await setup();
    for (const [domain, body] of [[POLICY_OP, opAt(NOW + 29 * DAY)], [POLICY, policyAt(NOW + 29 * DAY)]] as const) {
      expect(await s.outcome(domain, body)).toMatchObject({ ok: false, code: 'clock-ahead' });
    }
  });

  it('(b) +100 s is accepted (inside the 120 s skew allowance), for both domains', async () => {
    const s = await setup();
    expect(await s.outcome(POLICY_OP, opAt(NOW + 100))).toBe('opened');
    expect(await s.outcome(POLICY, policyAt(NOW + 100))).toBe('opened');
  });

  it('(c) +121 s is refused, +120 s is accepted (the bound is exact)', async () => {
    const s = await setup();
    expect(MAX_ISSUED_AT_AHEAD_SECONDS).toBe(120);
    expect(await s.outcome(POLICY_OP, opAt(NOW + 121))).toMatchObject({ ok: false, code: 'clock-ahead' });
    expect(await s.outcome(POLICY, policyAt(NOW + 121))).toMatchObject({ ok: false, code: 'clock-ahead' });
    expect(await s.outcome(POLICY_OP, opAt(NOW + 120))).toBe('opened');
  });

  it('(d) a normal body (dated now) is accepted in every domain that carries issuedAt', async () => {
    // One core per domain: the extension limits how often a page opens its window (MAX_OPENS per minute), and the clock must stay at NOW.
    const normal: Array<[string, Record<string, unknown>]> = [
      [POLICY, policyBody()],
      [POLICY_OP, policyOpBody()],
      ['machine/revocation/v1', revocationBody()],
      ['machine/aliases/v1', aliasesBody()],
      ['machine/notice-recipients/v1', noticeRecipientsBody()],
      ['machine/requests-list/v1', requestsListBody()],
      ['machine/policy-read/v1', policyReadBody()]
    ];
    for (const [domain, body] of normal) expect([domain, await (await setup()).outcome(domain, body)]).toEqual([domain, 'opened']);
  });

  it('a notBefore far ahead is refused even when issuedAt is honest (a deferred time bomb)', async () => {
    const s = await setup();
    expect(await s.outcome(POLICY_OP, opAt(NOW, NOW + 2 * DAY))).toMatchObject({ ok: false, code: 'clock-ahead', message: expect.stringContaining('notBefore') });
    expect(await s.outcome(POLICY, policyAt(NOW, NOW + 121))).toMatchObject({ ok: false, code: 'clock-ahead' });
  });

  it('every other domain that carries issuedAt is bounded too', async () => {
    const s = await setup();
    const far = NOW + 29 * DAY;
    expect(await s.outcome('machine/revocation/v1', { ...revocationBody(), issuedAt: far })).toMatchObject({ code: 'clock-ahead' });
    expect(await s.outcome('machine/aliases/v1', { ...aliasesBody(), issuedAt: far })).toMatchObject({ code: 'clock-ahead' });
    expect(await s.outcome('machine/notice-recipients/v1', { ...noticeRecipientsBody(), issuedAt: far })).toMatchObject({ code: 'clock-ahead' });
    expect(await s.outcome('machine/requests-list/v1', { ...requestsListBody(), issuedAt: far, expiresAt: far + 30 })).toMatchObject({ code: 'clock-ahead' });
    expect(await s.outcome('machine/policy-read/v1', { ...policyReadBody(), issuedAt: far, expiresAt: far + 30 })).toMatchObject({ code: 'clock-ahead' });
    expect(await s.outcome('machine/document/v2', { ...documentBody(), issuedAt: far, expiresAt: far + DAY })).toMatchObject({ code: 'clock-ahead' });
  });

  it('a body dated too far behind is refused (clock-behind), the bound is exact', async () => {
    const s = await setup();
    expect(MAX_ISSUED_AT_BEHIND_SECONDS).toBe(600);
    expect(await s.outcome(POLICY, { ...policyBody(), issuedAt: NOW - 601, notBefore: NOW - 601, notAfter: NOW + DAY })).toMatchObject({ ok: false, code: 'clock-behind' });
    expect(await s.outcome(POLICY, { ...policyBody(), issuedAt: NOW - 600, notBefore: NOW - 600, notAfter: NOW + DAY })).toBe('opened');
    expect(await s.outcome(POLICY_OP, opAt(NOW - 29 * DAY, NOW - 29 * DAY))).toMatchObject({ code: 'clock-behind' });
  });

  it('the refusal names the cause, both clocks and the fix', async () => {
    const s = await setup();
    const reply = (await s.outcome(POLICY_OP, opAt(NOW + 29 * DAY))) as { message: string };
    expect(reply.message).toContain('issuedAt');
    expect(reply.message).toContain(new Date((NOW + 29 * DAY) * 1000).toISOString());
    expect(reply.message).toContain(new Date(NOW * 1000).toISOString());
    expect(reply.message).toContain('120 s');
    expect(reply.message).toContain("fix the clock of this computer or of the page's machine");
    expect(reply.message).toContain("the extension clock is the Chrome machine's");
    expect(reply.message).toContain('machine/policy-op/v1');
  });

  it('the bound follows the extension clock, not the page: advancing the clock makes a once-future body acceptable', async () => {
    const s = await setup();
    const body = policyAt(NOW + 3600);
    expect(await s.outcome(POLICY, body)).toMatchObject({ code: 'clock-ahead' });
    s.clock.advance(3600 * 1000);
    expect(await s.outcome(POLICY, body)).toBe('opened');
  });

  it('sign-many: one far-future document refuses the whole action, before anything is shown; the refusal names the item', async () => {
    const s = await setup();
    const ok = { kind: 'sign', domain: POLICY, body: s.withKey({ ...policyBody(), target: U1 }) };
    const bad = { kind: 'sign', domain: POLICY_OP, body: s.withKey(opAt(NOW + 29 * DAY)) };
    const reply = (await s.outcomeMany([ok, bad])) as { ok: boolean; code: string; message: string };
    expect(reply).toMatchObject({ ok: false, code: 'clock-ahead' });
    expect(reply.message).toContain('item 1');
  });

  it('status says the bound is on (the page reads its absence as an old extension), and the list of domains is the one the page knows', async () => {
    const s = await setup();
    expect(await s.core.handleExternal(page, { v: 1, type: 'status' })).toMatchObject({ paired: true, clockBound: true });
    expect([...BOUNDED_DOMAIN_NAMES].sort()).toEqual([...CLOCK_BOUND_DOMAINS].sort());
  });
});
