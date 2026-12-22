import type { AdminPolicySignedReport, PolicyBody, SignedPolicy } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import type { DistributionReport } from './distribute.js';
import { auditSignedPolicy, deliveryFromReport } from './policyAuditCli.js';

// What the CLI tells the audit log after it signed a policy (MACH-149): the delivery word from the distribution report, counts against the policy it was edited from, and a loud
// warning when the line could not be written. Fakes only.

const empty = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1 });
const body = (over: Record<string, unknown> = {}): PolicyBody => ({ v: 1, version: 7, baseVersion: 6, target: 'uuid-laptop', adminKeyId: 'k', issuedAt: 1, notBefore: 1, notAfter: 9, defaults: [], peers: {}, ...over }) as unknown as PolicyBody;
const signed = (b: PolicyBody = body()): SignedPolicy => ({ body: b, signature: 'sig' }) as unknown as SignedPolicy;
const TARGET = { uuid: 'uuid-laptop', name: 'laptop' };

describe('deliveryFromReport', () => {
  it('installed here', () => expect(deliveryFromReport(empty(), { failed: false, toSelf: true, errText: '' })).toEqual({ delivery: 'installed' }));
  it('acknowledged over the peer channel', () => {
    const r = { ...empty(), direct: [{ toUuid: 'u', toName: 'laptop', kind: 'policy' as const, outcome: 'installed' as const, ms: 1 }] };
    expect(deliveryFromReport(r, { failed: false, toSelf: false, errText: '' })).toEqual({ delivery: 'acknowledged' });
  });
  it('handed over an introduction session', () => {
    const r = { ...empty(), direct: [{ toUuid: 'u', toName: 'laptop', kind: 'policy' as const, outcome: 'installed' as const, handedOver: true as const, ms: 1 }] };
    expect(deliveryFromReport(r, { failed: false, toSelf: false, errText: '' })).toEqual({ delivery: 'handed-over' });
  });
  it('stored in the relay inbox, with the reason the direct attempt failed', () => {
    const r = { ...empty(), delivered: 1, fallbacks: [{ toUuid: 'u', toName: 'laptop', kind: 'policy' as const, code: 'unreachable' as const, cause: 'connection refused', ms: 1 }] };
    expect(deliveryFromReport(r, { failed: false, toSelf: false, errText: '' })).toEqual({ delivery: 'inbox', cause: 'connection refused' });
  });
  it('offline, with its cause', () => {
    const r = { ...empty(), offline: [{ toUuid: 'u', toName: 'laptop', kind: 'policy' as const, cause: 'no answer' }] };
    expect(deliveryFromReport(r, { failed: false, toSelf: false, errText: '' })).toEqual({ delivery: 'offline', cause: 'no answer' });
  });
  it('failed, with the failure text', () => {
    expect(deliveryFromReport(empty(), { failed: true, toSelf: false, errText: 'laptop   failed: too large' })).toEqual({ delivery: 'failed', cause: 'laptop failed: too large' });
  });
});

describe('auditSignedPolicy', () => {
  it('sends the counts against the policy it was edited from, never an entry', async () => {
    const sent: AdminPolicySignedReport[] = [];
    const previous = body({ version: 6, baseVersion: 5 });
    const next = body({ defaults: [{ shell: 'sh', command: 'git status' }] });
    const warning = await auditSignedPolicy({ signed: signed(next), previous, target: TARGET, delivery: 'installed' }, async (r) => void sent.push(r));
    expect(warning).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ via: 'cli', target: 'uuid-laptop', targetName: 'laptop', version: 7, baseVersion: 6, delivery: 'installed', change: { added: 1, removed: 0 } });
    expect(JSON.stringify(sent[0])).not.toContain('git status');
  });

  it('passes the warning of the writer on, so nothing is silent', async () => {
    const warning = await auditSignedPolicy({ signed: signed(), previous: undefined, target: TARGET, delivery: 'failed', cause: 'x' }, async () => 'the audit log could not take the line');
    expect(warning).toBe('the audit log could not take the line');
  });

  it('a writer that throws is a warning with the cause and the Fix, never an exception', async () => {
    const warning = await auditSignedPolicy({ signed: signed(), previous: undefined, target: TARGET, delivery: 'installed' }, async () => {
      throw new Error('boom');
    });
    expect(warning).toMatch(/signed.*boom.*Fix/s);
  });
});
