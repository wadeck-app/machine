import { describe, expect, it } from 'vitest';
import { keyId as coreKeyId, WINDOW_MAX_SECONDS } from '@wadeck-app/machine-core';
import { newPair, uuid, webKeyFrom } from '../test-support/kit.js';
import type { PolicyBody } from '@wadeck-app/machine-core';
import { assertPolicyWindow, POLICY_MAX_WINDOW_SECONDS, signPolicy } from './documents.js';
import { nextPolicyBody, nextPolicyBodyMany } from './policyEdit.js';
import { assertBodyForDomain } from './signer/bodies.js';

// MACH-240 (d), browser twin of machine-core policyWindowCap.test.ts: a whole policy is signed and shown only with a window of at most 30 days.

const NOW = 1_800_000_000;
const DAY = 86_400;
const TARGET = uuid();
const bodyOf = (adminKeyId: string, window: number, over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 1, target: TARGET, version: 1, baseVersion: 0, adminKeyId, issuedAt: NOW, notBefore: NOW, notAfter: NOW + window, defaults: [{ shell: 'sh', command: 'uptime' }], peers: {}, ...over,
});

describe('policy window cap (30 days), browser twin', () => {
  it('the cap is the one of machine-core', () => {
    expect(POLICY_MAX_WINDOW_SECONDS).toBe(WINDOW_MAX_SECONDS);
  });

  it('30 days is accepted, one second more is refused with the cause and the fix; an early notBefore counts', () => {
    expect(() => assertPolicyWindow(bodyOf('a'.repeat(32), 30 * DAY))).not.toThrow();
    expect(() => assertPolicyWindow(bodyOf('a'.repeat(32), 30 * DAY + 1))).toThrow(/30 days.*sign it again/s);
    expect(() => assertPolicyWindow(bodyOf('a'.repeat(32), 30 * DAY, { notBefore: NOW - 10 }))).toThrow(/30 days/);
  });

  it('signPolicy refuses a longer window', async () => {
    const pair = newPair();
    await expect(signPolicy(bodyOf(coreKeyId(pair.publicKey), 40 * DAY), await webKeyFrom(pair))).rejects.toThrow(/30 days/);
  });

  it('the extension refuses to show a policy body with a longer window (bad body, names the field and the fix)', () => {
    const body = { v: 1, target: TARGET, version: 1, baseVersion: 0, adminKeyId: 'a'.repeat(32), issuedAt: NOW, notBefore: NOW, notAfter: NOW + 31 * DAY, defaults: [], peers: {} };
    expect(() => assertBodyForDomain('machine/policy/v1', body)).toThrow(/30 days/);
  });

  it('the builders refuse a windowSeconds above 30 days', () => {
    const ctx = { target: TARGET, adminKeyId: 'a'.repeat(32), now: NOW, windowSeconds: 31 * DAY };
    expect(() => nextPolicyBody(undefined, ctx, { kind: 'allow', entry: { shell: 'sh', command: 'echo hi' } })).toThrow(/30 days/);
    expect(() => nextPolicyBodyMany(undefined, ctx, [{ shell: 'sh', command: 'echo hi' }])).toThrow(/30 days/);
  });
});
