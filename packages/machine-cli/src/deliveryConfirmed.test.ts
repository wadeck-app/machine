import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deliveryConfirmed } from './policyRecord.js';
import { FileAuditLog } from './stores.js';

// `deliveryConfirmed` reads the REAL audit log: every line is `{ seq, prev, entry, hash }` written by FileAuditLog (the old test wrote the bare entry).

const UUID = '22222222-2222-4222-8222-222222222222';
let dir: string;
let log: FileAuditLog;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-delivery-'));
  log = new FileAuditLog(join(dir, 'audit.log'), { segmentMaxBytes: 2500, keepTailLines: 2, onNotice: () => undefined });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const signed = (version: number, delivery: string): void =>
  log.write({ ts: '2026-12-24T10:00:00.000Z', event: 'admin-policy-signed', via: 'cli', target: UUID, targetName: 'laptop', version, baseVersion: version - 1, added: 1, removed: 0, delivery });

describe('deliveryConfirmed on a real chained audit log', () => {
  it.each(['acknowledged', 'installed'])('confirms a version whose line says "%s"', (delivery) => {
    signed(4, delivery);
    const r = deliveryConfirmed(dir, UUID, 4);
    expect(r.confirmed).toBe(true);
    expect(r.why).toContain(delivery);
  });

  it.each(['failed', 'inbox', 'offline', 'handed-over'])('does not confirm "%s" and says the word', (delivery) => {
    signed(4, delivery);
    const r = deliveryConfirmed(dir, UUID, 4);
    expect(r.confirmed).toBe(false);
    expect(r.why).toContain(delivery);
  });

  it('does not confirm another version or another target, and says there is no line', () => {
    signed(3, 'acknowledged');
    expect(deliveryConfirmed(dir, UUID, 4)).toMatchObject({ confirmed: false, why: expect.stringMatching(/no line for this version/) });
    log.write({ ts: '2026-12-24T10:00:00.000Z', event: 'admin-policy-signed', via: 'cli', target: '33333333-3333-4333-8333-333333333333', version: 4, delivery: 'acknowledged' });
    expect(deliveryConfirmed(dir, UUID, 4).confirmed).toBe(false);
  });

  it('the newest line of a version wins (a failed attempt then an acknowledged one)', () => {
    signed(4, 'failed');
    signed(4, 'acknowledged');
    expect(deliveryConfirmed(dir, UUID, 4).confirmed).toBe(true);
  });

  it('finds the line in an archive of a rotated log', () => {
    signed(4, 'acknowledged');
    for (let i = 0; i < 40; i++) log.write({ ts: '2026-12-24T11:00:00.000Z', event: 'refused', source: UUID, reason: 'not-listed', id: `i${i}`, shell: 'sh', command: `echo ${i}`, pad: 'x'.repeat(60) });
    expect(deliveryConfirmed(dir, UUID, 4).confirmed).toBe(true);
  });

  it('a command text that contains the event name is not a delivery (the event key is the writer\'s, not the content)', () => {
    log.write({ ts: '2026-12-24T11:00:00.000Z', event: 'accepted', source: UUID, shell: 'sh', command: `echo "event":"admin-policy-signed" "delivery":"acknowledged" ${UUID}`, version: 4 });
    expect(deliveryConfirmed(dir, UUID, 4).confirmed).toBe(false);
  });
});
