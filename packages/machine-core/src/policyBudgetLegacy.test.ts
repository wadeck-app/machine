import { describe, expect, it } from 'vitest';
import { checkPolicySize } from './policyBudget.js';
import type { PolicyBody, PolicyEntry } from './policy.js';

// A policy sealed over 16 KiB fits the relay now (64 KiB), but a machine on an older build refuses it as too-large: the admin is told before the passphrase.

const body = (n: number): PolicyBody => ({
  v: 1,
  target: '11111111-1111-4111-8111-111111111111',
  version: 2,
  baseVersion: 1,
  adminKeyId: 'a'.repeat(32),
  issuedAt: 1_800_000_000,
  notBefore: 1_800_000_000,
  notAfter: 1_800_100_000,
  defaults: Array.from({ length: n }, (_, i): PolicyEntry => ({ shell: 'sh', command: `echo ${i} `.padEnd(110, 'x') })),
  peers: {},
});

describe('checkPolicySize: the note for older builds', () => {
  it('none under 16 KiB sealed', () => {
    expect(checkPolicySize(body(10), 'box').olderBuildsNote).toBeUndefined();
  });

  it('over 16 KiB and under the cap: says an older target refuses it and the fix', () => {
    const size = checkPolicySize(body(150), 'box');
    expect(size.over).toBe(false);
    expect(size.olderBuildsNote).toMatch(/older build.*16 KiB.*machine cli update/);
  });

  it('over the cap: the refusal, not the note', () => {
    const size = checkPolicySize(body(600), 'box');
    expect(size.over).toBe(true);
    expect(size.olderBuildsNote).toBeUndefined();
  });
});
