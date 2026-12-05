import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { planPrune, type PruneCandidate, type PrunePlan } from '@wadeck-app/machine-core';
import { auditLayout, listArchives, parseEdge, readFirstLine, readLastLine, readLines, type AuditLayout } from './auditStore.js';
import { withFileLock } from './fsutil.js';
import { FileAuditLog, type AuditLogOptions } from './stores.js';

// `machine audit prune` (ROT-6): the oldest archives are deleted by a person, never by the daemon, and the deletion is chained in the log BEFORE the files go.

/** The archives as prune candidates: the ends of each are read (two small reads), never the whole file. */
export function pruneCandidates(layout: AuditLayout): PruneCandidate[] {
  const out: PruneCandidate[] = [];
  for (const a of listArchives(layout).archives) {
    const first = parseEdge(readFirstLine(a.path));
    const last = parseEdge(readLastLine(a.path));
    if (first === null || last === null || first.seq !== a.firstSeq || last.seq !== a.lastSeq) {
      throw new Error(`${a.path} cannot be pruned: its first or last entry is not an audit entry matching its name (entries #${a.firstSeq + 1}..#${a.lastSeq + 1}). Run machine audit verify, keep a copy of the file, restore it from a backup, then prune again`);
    }
    out.push({ name: a.name, firstSeq: a.firstSeq, lastSeq: a.lastSeq, lastHash: last.hash, entries: a.lastSeq - a.firstSeq + 1, bytes: a.bytes, oldestTs: first.ts ?? 'unknown', newestTs: last.ts ?? 'unknown' });
  }
  return out;
}

export function planAuditPrune(file: string, keep: number, via: string): PrunePlan {
  return planPrune(pruneCandidates(auditLayout(file)), keep, via);
}

export interface PruneOptions extends AuditLogOptions {
  /** Tests only: called after the `audit-pruned` entry is written and before the first file is deleted; throwing simulates a crash there. */
  afterSeal?: () => void;
}

/**
 * Writes the ONE `audit-pruned` entry, then deletes the archives and their sidecars. A run that stopped between the two finds its own entry in the
 * log and only finishes the deletion (the entry is never written twice). Under the lock of the log: no daemon may hold its chain head meanwhile (the caller checks).
 */
export function applyAuditPrune(file: string, plan: Extract<PrunePlan, { ok: true }>, options: PruneOptions = {}): { deleted: number; sealWritten: boolean } {
  if (plan.seal === null) return { deleted: 0, sealWritten: false };
  const seal = plan.seal;
  const layout = auditLayout(file);
  return withFileLock(file, () => {
    const log = new FileAuditLog(file, options);
    const already = existsSync(file) && readLines(file).some((l) => {
      try {
        const e = (JSON.parse(l) as { entry?: { event?: unknown; lastSeq?: unknown; lastHash?: unknown } }).entry;
        return e?.event === 'audit-pruned' && e.lastSeq === seal.lastSeq && e.lastHash === seal.lastHash;
      } catch {
        return false;
      }
    });
    if (!already) log.writeSeal(seal);
    options.afterSeal?.();
    let deleted = 0;
    for (const name of plan.files) {
      const path = join(layout.archiveDir, name);
      if (!existsSync(path)) continue;
      unlinkSync(path);
      if (!name.endsWith('.meta.json')) deleted += 1;
    }
    return { deleted, sealWritten: !already };
  });
}
