import { describe, expect, it } from 'vitest';
import type { SignedDocument } from '@wadeck-app/machine-core';
import type { DirectAttempt } from './directDelivery.js';
import { emptyReport, formatDistribution, put, type DeliveryContext } from './distribute.js';
import { noRelayClient } from './noRelayClient.js';

// Delivery with no relay (relay-free.md section 10): a machine that cannot be reached is OFFLINE, not a failure of the approval; a machine that answered and refused is a failure.

const doc = (id: string): SignedDocument => ({ body: { id, kind: 'peer' } }) as unknown as SignedDocument;
const sender = (direct: (uuid: string) => DirectAttempt): DeliveryContext => ({ client: noRelayClient(), adminUuid: 'admin', now: () => 1000, configDir: 'unused', direct: async (to) => direct(to.uuid) });
const nas = { uuid: '11111111-1111-4111-8111-111111111111', name: 'nas' };
const laptop = { uuid: '22222222-2222-4222-8222-222222222222', name: 'laptop' };
const unreachable: DirectAttempt = { ok: false, code: 'unreachable', cause: 'connect ECONNREFUSED 10.0.0.5:47921', ms: 5 };

describe('put without a relay', () => {
  it('an unreachable machine is recorded as offline, not as a failure, and is not said to be in a relay inbox', async () => {
    const report = emptyReport();
    report.machines = 1;
    await put(sender(() => unreachable), report, nas, 'peer', () => doc('d1'));
    expect(report.failures).toEqual([]);
    expect(report.offline).toEqual([{ toUuid: nas.uuid, toName: 'nas', kind: 'peer', cause: 'connect ECONNREFUSED 10.0.0.5:47921' }]);
    expect(report.fallbacks ?? []).toEqual([]);
    const text = formatDistribution(report, 'the approval', `machine admin distribute ${nas.uuid}`);
    expect(text.failed).toBe(false);
    expect(text.err).toBe('');
    expect(text.out).toMatch(/nas +waiting: offline, not told yet/);
    expect(text.out).toContain(`machine admin distribute ${nas.uuid}`);
    expect(text.out).not.toMatch(/in the relay inbox/);
  });

  it('a machine that answered and refused the document is a failure with its cause', async () => {
    const report = emptyReport();
    await put(sender(() => ({ ok: false, code: 'refused', cause: 'nas refused the document (unverified)', ms: 5 })), report, nas, 'peer', () => doc('d1'));
    expect(report.offline ?? []).toEqual([]);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]?.message).toMatch(/refused the document/);
    expect(formatDistribution(report, 'the approval', 'retry').failed).toBe(true);
  });

  it('no direct channel at all and no relay: still a failure (nothing was tried)', async () => {
    const report = emptyReport();
    await put({ client: noRelayClient(), adminUuid: 'admin', now: () => 1000, configDir: 'unused' }, report, nas, 'peer', () => doc('d1'));
    expect(report.failures).toHaveLength(1);
  });

  it('several machines: the delivered one counts, the offline ones are named once each with their kinds, exit stays clean', async () => {
    const report = emptyReport();
    report.machines = 2;
    const s = sender((uuid) => (uuid === nas.uuid ? { ok: true, outcome: 'installed', ms: 3 } : unreachable));
    await put(s, report, nas, 'peer', () => doc('d1'));
    await put(s, report, laptop, 'peer', () => doc('d2'));
    await put(s, report, laptop, 'aliases', () => doc('d3'));
    const text = formatDistribution(report, 'the approval', 'machine admin distribute x');
    expect(text.failed).toBe(false);
    expect(text.out).toMatch(/nas +delivered\n/);
    expect(text.out.match(/^ +laptop /gm)).toHaveLength(1);
    expect(text.out).toContain('not told yet: laptop\n');
  });
});
