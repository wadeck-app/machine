import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from './fsutil.js';

// Which machines were SENT an encrypted admin key copy (decision 177, section 4: "a copy cannot be recalled"). Written when an approval carried the file and when
// `machine admin share-key` delivered one; read by `share-key` (a machine that already holds a copy is refused) and by `machine admin revoke` (it warns that the
// revoked machine keeps the file). It says a copy WAS SENT, not that it was accepted there. Not secret (uuid, name, key id, date, route), never removed.

export interface CopyRecord {
  uuid: string;
  /** The name at the time it was sent. */
  name: string;
  adminKeyId: string;
  /** Epoch seconds. */
  at: number;
  via: 'approval' | 'share-key';
}

export function copyLedgerFile(configDir: string): string {
  return join(configDir, 'admin-key-copies.json');
}

export function readCopyLedger(configDir: string): CopyRecord[] {
  const file = copyLedgerFile(configDir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw new Error(`cannot read ${file}: ${(e as Error).message}. It records which machines were sent a copy of the admin key: fix its permissions`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON: it records which machines were sent a copy of the admin key. Restore it from a backup; if it is lost, assume every machine enrolled since the admin key copy was introduced holds one`);
  }
  const copies = (raw as { v?: unknown; copies?: unknown } | null)?.copies;
  if (typeof raw !== 'object' || raw === null || (raw as { v?: unknown }).v !== 1 || !Array.isArray(copies)) {
    throw new Error(`${file} does not have the expected content (damaged, or written by a newer machine: update machine). Restore it from a backup`);
  }
  return copies.map((c): CopyRecord => {
    const r = c as Partial<CopyRecord> | null;
    if (r === null || typeof r !== 'object' || typeof r.uuid !== 'string' || typeof r.name !== 'string' || typeof r.adminKeyId !== 'string' || typeof r.at !== 'number' || (r.via !== 'approval' && r.via !== 'share-key')) {
      throw new Error(`${file} holds an entry that is not a copy record: it is damaged. Restore it from a backup`);
    }
    return { uuid: r.uuid, name: r.name, adminKeyId: r.adminKeyId, at: r.at, via: r.via };
  });
}

/** Records that a copy was sent to `record.uuid`. A second record for the same machine replaces the first (the latest), the machine is never forgotten. */
export function recordCopySent(configDir: string, record: CopyRecord): void {
  const file = copyLedgerFile(configDir);
  withFileLock(file, () => {
    const others = readCopyLedger(configDir).filter((c) => c.uuid !== record.uuid);
    writeFileAtomic(file, `${JSON.stringify({ v: 1, copies: [...others, { uuid: record.uuid, name: record.name, adminKeyId: record.adminKeyId, at: record.at, via: record.via }] }, null, 2)}\n`, 0o644);
  });
}

export function copyHolder(configDir: string, uuid: string): CopyRecord | undefined {
  return readCopyLedger(configDir).find((c) => c.uuid === uuid);
}
