import { describe, expect, it } from 'vitest';
import { WINDOW_MAX_SECONDS } from './convergentFold.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import { POLICY_MAX_WINDOW_SECONDS, applyPolicy, assertPolicyWindow, signPolicy, type PolicyBody } from './policy.js';
import { nextDenyBody, nextPolicyBody, nextPolicyBodyMany } from './policyEdit.js';

// MACH-240 (d): a whole policy is admitted only with notAfter - issuedAt <= 30 days (convergent-policy-model.md section 6). Before, the window was whatever the signer chose.

const NOW = 1_800_000_000;
const DAY = 86_400;
const TARGET = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

const bodyOf = (adminKeyId: string, window: number, over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 1, target: TARGET, version: 1, baseVersion: 0, adminKeyId, issuedAt: NOW, notBefore: NOW, notAfter: NOW + window, defaults: [{ shell: 'sh', command: 'uptime' }], peers: {}, ...over,
});

describe('policy window cap (30 days)', () => {
  it('the cap is the one of the fold', () => {
    expect(POLICY_MAX_WINDOW_SECONDS).toBe(WINDOW_MAX_SECONDS);
  });

  it('30 days exactly is accepted, one second more is refused with cause and fix', () => {
    expect(() => assertPolicyWindow(bodyOf('a'.repeat(32), 30 * DAY))).not.toThrow();
    expect(() => assertPolicyWindow(bodyOf('a'.repeat(32), 30 * DAY + 1))).toThrow(/30 days.*(shorten|sign it again)/s);
  });

  it('an early notBefore cannot stretch the window past 30 days either', () => {
    expect(() => assertPolicyWindow(bodyOf('a'.repeat(32), 30 * DAY, { notBefore: NOW - 10 }))).toThrow(/30 days/);
  });

  it('signPolicy refuses a longer window and signs nothing', () => {
    const admin = generateSigningKeyPair();
    expect(() => signPolicy(bodyOf(keyId(admin.publicKey), 40 * DAY), admin.privateKeyPkcs8)).toThrow(/30 days/);
  });

  it('applyPolicy refuses a signed policy with a longer window (malformed, names the cap)', () => {
    const admin = generateSigningKeyPair();
    const body = bodyOf(keyId(admin.publicKey), 40 * DAY);
    // Signed without the cap, as a build older than the cap would: the target must still refuse it.
    const signed = { body, signature: signPolicy(bodyOf(keyId(admin.publicKey), 3 * DAY), admin.privateKeyPkcs8).signature };
    expect(applyPolicy({ version: 0, highestSeen: 0 }, signed, { adminPublicKey: admin.publicKey, now: NOW, targetUuid: TARGET })).toMatchObject({ ok: false, reason: 'malformed', message: expect.stringMatching(/30 days/) });
  });

  it('the builders refuse a windowSeconds above 30 days instead of building a body that cannot be signed', () => {
    const ctx = { target: TARGET, adminKeyId: 'a'.repeat(32), now: NOW, windowSeconds: 31 * DAY };
    expect(() => nextPolicyBody(undefined, ctx, { kind: 'allow', entry: { shell: 'sh', command: 'echo hi' } })).toThrow(/30 days/);
    expect(() => nextPolicyBodyMany(undefined, ctx, [{ shell: 'sh', command: 'echo hi' }])).toThrow(/30 days/);
    expect(() => nextDenyBody(undefined, ctx, { kind: 'block', entry: { shell: 'sh', command: 'reboot' } })).toThrow(/30 days/);
    const ok = nextPolicyBody(undefined, { ...ctx, windowSeconds: 30 * DAY }, { kind: 'allow', entry: { shell: 'sh', command: 'echo hi' } });
    expect(ok.changed).toBe(true);
  });
});
