import { createHash } from 'node:crypto';
import { atMsOf, parseAuditLine } from './activity.js';
import type { AllowedListView } from './allowedList.js';
import { useKey } from './allowedUse.js';

// Usage stats (spec 2026-12-24_audit-retention-and-usage-stats.md section 3), pure part: the key of a use, the fold of audit lines into last
// uses and the lookup of an allowed entry. No I/O, no clock. The store file is in machine-cli.

/** Key of a use: sha256 hex of `source NUL shell NUL text` (text = the template of a typed entry, else the command). The text itself is not stored. */
export function lastUseKey(source: string, shell: string, text: string): string {
  return createHash('sha256').update(`${source}\u0000${shell}\u0000${text}`).digest('hex');
}

export interface FoldedUses {
  /** Epoch seconds of the newest accepted use, by `lastUseKey`. */
  uses: Map<string, number>;
  /** Highest `seq` of a parsed line (also of lines that are not uses), null when no line had one. */
  throughSeq: number | null;
  /** Seq and ts of the first line read that parsed: tells whether the journal still starts at entry 1. */
  firstSeq: number | null;
  firstTs: string | null;
  scanned: number;
  damaged: number;
}

/** One `accepted` line as a use: the key and the time (epoch seconds), or undefined when the line is not a usable use. */
export function acceptedUseOf(entry: Record<string, unknown>): { key: string; at: number } | undefined {
  const ms = atMsOf(entry);
  const { source, shell } = entry;
  if (entry['event'] !== 'accepted' || Number.isNaN(ms) || typeof shell !== 'string' || typeof source !== 'string') {
    return undefined;
  }
  const text = typeof entry['template'] === 'string' ? entry['template'] : typeof entry['command'] === 'string' ? entry['command'] : undefined;
  if (text === undefined) {
    return undefined;
  }
  return { key: lastUseKey(source, shell, text), at: ms / 1000 };
}

/** Fold audit lines (any order, normally oldest first) into the newest use of each tuple. `afterSeq`: lines up to this seq are already folded in and skipped. */
export function foldAcceptedUses(lines: Iterable<string>, options: { afterSeq?: number | null; into?: Map<string, number> } = {}): FoldedUses {
  const uses = options.into ?? new Map<string, number>();
  const after = options.afterSeq ?? null;
  let throughSeq: number | null = null;
  let firstSeq: number | null = null;
  let firstTs: string | null = null;
  let scanned = 0;
  let damaged = 0;
  for (const line of lines) {
    scanned += 1;
    const parsed = parseAuditLine(line);
    if (parsed === undefined) {
      damaged += 1;
      continue;
    }
    if (firstSeq === null) {
      firstSeq = parsed.seq;
      firstTs = typeof parsed.entry['ts'] === 'string' ? parsed.entry['ts'] : null;
    }
    if (after !== null && parsed.seq <= after) {
      continue;
    }
    if (throughSeq === null || parsed.seq > throughSeq) {
      throughSeq = parsed.seq;
    }
    const use = acceptedUseOf(parsed.entry);
    if (use === undefined) {
      continue;
    }
    const known = uses.get(use.key);
    if (known === undefined || use.at > known) {
      uses.set(use.key, use.at);
    }
  }
  return { uses, throughSeq, firstSeq, firstTs, scanned, damaged };
}

/**
 * The last use of each entry of the lists, by `useKey`, with the attribution of `lastAcceptedUses`: a peer with a list of its own is matched in
 * that list only, every other peer in the default list. `candidateSources`: the uuids of the peers that can have used the default list (the
 * hashed keys cannot be enumerated). A use by a peer that is in none of them is not attributed to a default entry.
 */
export function lookupLastUses(uses: ReadonlyMap<string, number>, lists: readonly AllowedListView[], candidateSources: readonly string[]): Map<string, number> {
  const at = new Map<string, number>();
  const ownPeers = new Set(lists.filter((l) => l.scope === 'peer' && l.peer !== undefined).map((l) => (l.peer as { uuid: string }).uuid));
  for (const list of lists) {
    const sources = list.scope === 'peer' ? [list.peer?.uuid ?? ''] : [...new Set(candidateSources)].filter((s) => !ownPeers.has(s));
    for (const entry of list.entries) {
      let best: number | undefined;
      for (const source of sources) {
        const when = uses.get(lastUseKey(source, entry.shell, entry.text));
        if (when !== undefined && (best === undefined || when > best)) {
          best = when;
        }
      }
      if (best !== undefined) {
        at.set(useKey(list, entry.index), best);
      }
    }
  }
  return at;
}
