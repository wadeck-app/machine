import { describe, expect, it } from 'vitest';
import { adminPolicySignedEntry, describePolicySigned, summarizePolicyChange } from './adminPolicySigned.js';
import type { PolicyBody, PolicyEntry } from './policy.js';

const TARGET = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const PEER = '3f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

const entry = (command: string, limits?: PolicyEntry['limits']): PolicyEntry => ({ shell: 'sh', command, ...(limits === undefined ? {} : { limits }) });
const body = (defaults: PolicyEntry[], extra: Partial<PolicyBody> = {}): PolicyBody => ({ v: 1, target: TARGET, version: 2, baseVersion: 1, adminKeyId: 'k', issuedAt: 1, notBefore: 1, notAfter: 2, defaults, peers: {}, ...extra });

describe('summarizePolicyChange', () => {
  it('counts the entries added and removed, and the lifetime kind of each added one', () => {
    const previous = body([entry('echo keep'), entry('echo gone')]);
    const next = body([entry('echo keep'), entry('echo one'), entry('echo two', { maxCalls: 3 }), entry('echo three', { expiresAt: 100 }), entry('echo four', { maxCalls: 1, expiresAt: 100 })]);
    expect(summarizePolicyChange(previous, next)).toEqual({ added: 4, removed: 1, denyAdded: 0, denyRemoved: 0, lifetimes: { permanent: 1, times: 1, until: 1, timesAndUntil: 1 } });
  });

  it('no previous policy: everything is added', () => {
    expect(summarizePolicyChange(undefined, body([entry('echo a')]))).toMatchObject({ added: 1, removed: 0, lifetimes: { permanent: 1 } });
  });

  it('an entry whose limits changed is one removed and one added (it is another entry for the counters)', () => {
    expect(summarizePolicyChange(body([entry('echo a', { maxCalls: 1 })]), body([entry('echo a', { maxCalls: 5 })]))).toMatchObject({ added: 1, removed: 1, lifetimes: { times: 1 } });
  });

  it('the lists of the peers count too, and the same entry in two lists counts twice', () => {
    const next = body([entry('echo a')], { peers: { [PEER]: [entry('echo a')] } });
    expect(summarizePolicyChange(body([]), next)).toMatchObject({ added: 2 });
  });

  it('counts the blocked commands added and removed', () => {
    const previous = body([], { v: 4, deny: [{ shell: 'sh', command: 'rm -rf /' }] });
    const next = body([], { v: 4, deny: [{ shell: 'sh', command: 'shutdown now' }, { shell: 'sh', command: 'reboot' }] });
    expect(summarizePolicyChange(previous, next)).toMatchObject({ added: 0, removed: 0, denyAdded: 2, denyRemoved: 1 });
  });
});

const change = { added: 2, removed: 1, denyAdded: 0, denyRemoved: 0, lifetimes: { permanent: 1, times: 0, until: 1, timesAndUntil: 0 } };
const report = { via: 'page' as const, target: TARGET, targetName: 'thinkcentre', version: 213, baseVersion: 212, change, delivery: 'acknowledged' as const };

describe('adminPolicySignedEntry', () => {
  it('is one line of ids, counts and a delivery result: no command text', () => {
    expect(adminPolicySignedEntry(report, '2026-12-22T10:00:00.000Z')).toEqual({
      ts: '2026-12-22T10:00:00.000Z',
      event: 'admin-policy-signed',
      via: 'page',
      target: TARGET,
      targetName: 'thinkcentre',
      version: 213,
      baseVersion: 212,
      added: 2,
      removed: 1,
      lifetimes: 'permanent 1, until 1',
      delivery: 'acknowledged',
    });
  });

  it('keeps the cause of an offline or failed delivery (one printable line, bounded), and a retry mark', () => {
    const line = adminPolicySignedEntry({ ...report, delivery: 'failed', cause: `relay\n\u202Edown ${'x'.repeat(500)}`, retry: true }, 'ts');
    expect(line['delivery']).toBe('failed');
    expect(line['retry']).toBe(true);
    const cause = line['cause'] as string;
    expect(cause).not.toMatch(/[\n\u202E]/);
    expect(cause.length).toBeLessThanOrEqual(300);
    expect(cause.startsWith('relay ?down')).toBe(true);
  });

  it('mentions the blocked commands only when there are some, and no lifetimes when nothing was added', () => {
    const line = adminPolicySignedEntry({ ...report, change: { added: 0, removed: 3, denyAdded: 1, denyRemoved: 0, lifetimes: { permanent: 0, times: 0, until: 0, timesAndUntil: 0 } } }, 'ts');
    expect(line['denyAdded']).toBe(1);
    expect(line).not.toHaveProperty('denyRemoved');
    expect(line).not.toHaveProperty('lifetimes');
  });
});

describe('describePolicySigned', () => {
  it('reads the line for a person, from the line of the log', () => {
    const line = adminPolicySignedEntry(report, 'ts');
    expect(describePolicySigned(line)).toBe('Policy v213 signed from the page for thinkcentre: +2 -1 (permanent 1, until 1); acknowledged by the target');
  });

  it('says the cause of a failed delivery', () => {
    const line = adminPolicySignedEntry({ ...report, delivery: 'failed', cause: 'relay down' }, 'ts');
    expect(describePolicySigned(line)).toBe('Policy v213 signed from the page for thinkcentre: +2 -1 (permanent 1, until 1); delivery failed: relay down');
  });
});
