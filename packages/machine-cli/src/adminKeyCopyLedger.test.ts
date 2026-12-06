import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyHolder, copyLedgerFile, readCopyLedger, recordCopySent } from './adminKeyCopyLedger.js';
import { createKeyCopyAuditor } from './adminKeyCopyAudit.js';

// The record of which machines were SENT an encrypted admin key copy (by an approval or by `machine admin share-key`): what `share-key` and `revoke` read.
// Not secret (uuids, names, dates), so it lives next to the other configuration. A copy cannot be recalled, so a record is never removed.

let dir: string;
const UUID = '14695579-c70a-44ea-9831-5284c05ea5a2';
const OTHER = '22222222-2222-4222-8222-222222222222';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-keyledger-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the copy ledger', () => {
  it('is empty when nothing was sent', () => {
    expect(readCopyLedger(dir)).toEqual([]);
    expect(copyHolder(dir, UUID)).toBeUndefined();
  });

  it('records a copy and finds its holder by uuid', () => {
    recordCopySent(dir, { uuid: UUID, name: 'laptop', adminKeyId: 'k1', at: 1_800_000_000, via: 'share-key' });
    expect(copyHolder(dir, UUID)).toMatchObject({ name: 'laptop', via: 'share-key', at: 1_800_000_000 });
    expect(copyHolder(dir, OTHER)).toBeUndefined();
  });

  it('records the same machine twice as ONE entry (the latest), never forgetting that a copy left', () => {
    recordCopySent(dir, { uuid: UUID, name: 'laptop', adminKeyId: 'k1', at: 1, via: 'approval' });
    recordCopySent(dir, { uuid: UUID, name: 'laptop2', adminKeyId: 'k1', at: 2, via: 'share-key' });
    expect(readCopyLedger(dir)).toHaveLength(1);
    expect(copyHolder(dir, UUID)).toMatchObject({ name: 'laptop2', at: 2 });
  });

  it('holds nothing secret: uuid, name, key id, date, route', () => {
    recordCopySent(dir, { uuid: UUID, name: 'laptop', adminKeyId: 'k1', at: 1, via: 'approval' });
    expect(Object.keys(JSON.parse(readFileSync(copyLedgerFile(dir), 'utf8')).copies[0]).sort()).toEqual(['adminKeyId', 'at', 'name', 'uuid', 'via']);
  });

  it('a damaged ledger is an error naming the file, never an empty list (a revoke would stay silent about a copy)', () => {
    writeFileSync(copyLedgerFile(dir), '{ nope');
    expect(() => readCopyLedger(dir)).toThrow(/admin-key-copies\.json.*not valid JSON/s);
  });
});

describe('the audit lines of an admin key copy', () => {
  const written: Array<Record<string, unknown>> = [];
  const auditor = () => {
    written.length = 0;
    return createKeyCopyAuditor({ configDir: dir, now: () => 1_800_000_000, write: (entry) => void written.push(entry) });
  };
  const ID = 'AAAAAAAAAAAAAAAAAAAAAA';

  it('writes sent, accepted and rejected with ids and results only', () => {
    const a = auditor();
    expect(a.record({ event: 'admin-key-copy-sent', id: ID, to: UUID, adminKeyId: 'k1' })).toEqual({ ok: true });
    expect(a.record({ event: 'admin-key-copy-accepted', id: ID, adminKeyId: 'k1', tested: true })).toEqual({ ok: true });
    expect(a.record({ event: 'admin-key-copy-rejected', id: ID, adminKeyId: 'k1' })).toEqual({ ok: true });
    expect(written.map((w) => w.event)).toEqual(['admin-key-copy-sent', 'admin-key-copy-accepted', 'admin-key-copy-rejected']);
    expect(written[0]).toMatchObject({ ts: '2027-01-15T08:00:00.000Z' });
  });

  it('refuses a field it does not know (nothing secret can ride in a line)', () => {
    const answer = auditor().record({ event: 'admin-key-copy-rejected', id: ID, adminKeyId: 'k1', hint: 'my passphrase hint' });
    expect(answer).toMatchObject({ ok: false });
    expect(written).toEqual([]);
  });

  it('refuses an event it does not know, and a malformed id', () => {
    expect(auditor().record({ event: 'admin-failed', id: ID, adminKeyId: 'k1' })).toMatchObject({ ok: false });
    expect(auditor().record({ event: 'admin-key-copy-rejected', id: 'not an id!', adminKeyId: 'k1' })).toMatchObject({ ok: false });
    expect(written).toEqual([]);
  });

  it('a write that fails says so (the action was done, the trace was not)', () => {
    const a = createKeyCopyAuditor({
      configDir: dir,
      now: () => 1,
      write: () => {
        throw new Error('disk full');
      },
    });
    const answer = a.record({ event: 'admin-key-copy-rejected', id: ID, adminKeyId: 'k1' });
    expect(answer).toMatchObject({ ok: false });
    expect((answer as { message: string }).message).toMatch(/disk full.*NOT recorded/s);
  });
});
