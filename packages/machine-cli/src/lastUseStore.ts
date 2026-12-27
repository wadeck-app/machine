import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { acceptedUseOf, foldAcceptedUses, lastUseKey } from '@wadeck-app/machine-core';
import { auditLayout, listArchives, readLastLine, readLines } from './auditStore.js';
import { writeFileAtomic } from './fsutil.js';

// The usage stats (spec 2026-12-24_audit-retention-and-usage-stats.md section 3): the last accepted use of each (peer, shell, command or template),
// in `<configDir>/last-use.json`. It is DERIVED data: the audit journal is the source, the file survives the pruning of the journal. Display data only:
// a failure to write it is a warning, never a refusal of a command (unlike usage.json, which gates a call limit).

export const LAST_USE_VERSION = 1;
/** Spec 3.4: the store keeps at most this many keys; the key with the oldest use is dropped first. */
export const LAST_USE_MAX_KEYS = 2000;
/** Spec 3.4: a key not used for this long is dropped at the flush. */
export const LAST_USE_MAX_AGE_DAYS = 400;
/** Spec 3.3: at most one write every 60 s (and at close). */
export const LAST_USE_FLUSH_MS = 60_000;

export interface LastUseData {
  v: 1;
  /** Seq of the last journal entry already folded in (-1: the journal was empty). */
  throughSeq: number;
  /** Set when a use before this time may be missing (the journal no longer started at entry 1, or keys were dropped): the page says "no use known since". */
  incompleteBefore: string | null;
  /** Hashed key (`lastUseKey`) to epoch seconds of the last use. */
  uses: Record<string, number>;
}

export type LastUseRead = { ok: true; data: LastUseData } | { ok: false; kind: 'missing' | 'corrupt' | 'version'; message: string };

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= -1;

/** Read the store file as the Allowed page does: a missing, corrupt or newer file is said with its path and the fix, never read as "nothing used". */
export function readLastUse(file: string): LastUseRead {
  if (!existsSync(file)) {
    return { ok: false, kind: 'missing', message: `${file} does not exist: the last use of the allowed commands is not known yet. Start the daemon with \`machine daemon\`: it builds the file from the audit log at start` };
  }
  let parsed: Partial<LastUseData> | null;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<LastUseData> | null;
  } catch (e) {
    return { ok: false, kind: 'corrupt', message: `${file} is not valid JSON (${(e as Error).message}): the daemon rebuilds it from the audit log at its next start (\`machine stop\`, then \`machine daemon\`); the last use of the allowed commands is not shown until then` };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, kind: 'corrupt', message: `${file} is not a JSON object: the daemon rebuilds it from the audit log at its next start (\`machine stop\`, then \`machine daemon\`)` };
  }
  if (parsed.v !== LAST_USE_VERSION) {
    return { ok: false, kind: 'version', message: `${file} has version ${String(parsed.v)}, this build reads version ${LAST_USE_VERSION}: the daemon of this build rebuilds it from the audit log at its next start (\`machine stop\`, then \`machine daemon\`)` };
  }
  const { throughSeq, incompleteBefore, uses } = parsed;
  const usesOk = typeof uses === 'object' && uses !== null && !Array.isArray(uses) && Object.values(uses).every((n) => typeof n === 'number' && Number.isFinite(n));
  if (!isCount(throughSeq) || !(incompleteBefore === null || typeof incompleteBefore === 'string') || !usesOk) {
    return { ok: false, kind: 'corrupt', message: `${file} has a field of the wrong type (throughSeq, incompleteBefore or uses): the daemon rebuilds it from the audit log at its next start (\`machine stop\`, then \`machine daemon\`)` };
  }
  return { ok: true, data: { v: LAST_USE_VERSION, throughSeq, incompleteBefore: incompleteBefore ?? null, uses: uses as Record<string, number> } };
}

/** The journal, oldest line first: the archives by firstSeq, then the active file. An archive deleted after the listing is the end of the history. Archives wholly at or below `skipThrough` are not read. */
function journalLines(auditFile: string, skipThrough: number | null): string[] {
  const out: string[] = [];
  for (const a of listArchives(auditLayout(auditFile)).archives) {
    if (skipThrough !== null && a.lastSeq <= skipThrough) {
      continue;
    }
    try {
      out.push(...readLines(a.path));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error(`cannot read ${a.path}: ${(e as Error).message}`);
      }
    }
  }
  if (existsSync(auditFile)) {
    out.push(...readLines(auditFile));
  }
  return out;
}

/** Seq of the newest journal entry, or null when there is no journal. */
function journalHeadSeq(auditFile: string): number | null {
  const last = existsSync(auditFile) ? readLastLine(auditFile) : undefined;
  if (last !== undefined) {
    try {
      const seq = (JSON.parse(last) as { seq?: unknown }).seq;
      if (typeof seq === 'number') {
        return seq;
      }
    } catch {
      // A damaged last line: the newest archive says where the log was.
    }
  }
  const archives = listArchives(auditLayout(auditFile)).archives;
  const newest = archives[archives.length - 1];
  return newest === undefined ? null : newest.lastSeq;
}

export interface LastUseOptions {
  /** Epoch milliseconds. */
  now?: () => number;
  /** A warning of the daemon log, without the `[warn]` prefix. */
  warn?: (text: string) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export class LastUseStore {
  private readonly uses = new Map<string, number>();
  private through = -1;
  private incomplete: string | null = null;
  private dirty = false;
  private lastFlushAt: number;
  private timer: unknown;
  private lastFlushWarning = '';
  private lastCapWarningDay = '';
  /** Journal entries folded in at open (a catch-up or a rebuild): 0 when the file was up to date. */
  replayed = 0;
  private readonly now: () => number;
  private readonly warn: (text: string) => void;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private constructor(private readonly file: string, options: LastUseOptions) {
    this.now = options.now ?? Date.now;
    this.warn = options.warn ?? (() => undefined);
    this.setTimer = options.setTimer ?? ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    });
    this.clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
    this.lastFlushAt = this.now();
  }

  /** Load the file and catch it up from the journal, or rebuild it (first start, corrupt file, other version, journal replaced). Always says what it did when it rebuilt. */
  static open(file: string, auditFile: string, options: LastUseOptions = {}): LastUseStore {
    const store = new LastUseStore(file, options);
    const read = readLastUse(file);
    const head = journalHeadSeq(auditFile);
    if (read.ok && (head === null || read.data.throughSeq <= head)) {
      for (const [k, v] of Object.entries(read.data.uses)) store.uses.set(k, v);
      store.through = read.data.throughSeq;
      store.incomplete = read.data.incompleteBefore;
      if (head !== null && head > store.through) {
        const folded = foldAcceptedUses(journalLines(auditFile, store.through), { afterSeq: store.through, into: store.uses });
        // Every entry between the watermark and the head of the journal is replayed once.
        store.replayed = head - store.through;
        if (folded.throughSeq !== null) {
          store.through = folded.throughSeq;
        }
        store.dirty = true;
      }
      store.flush();
      return store;
    }
    // Rebuild from the whole retained journal.
    const folded = foldAcceptedUses(journalLines(auditFile, null), { into: store.uses });
    store.through = folded.throughSeq ?? -1;
    store.replayed = folded.scanned - folded.damaged;
    if (folded.firstSeq !== null && folded.firstSeq > 0) {
      store.incomplete = folded.firstTs ?? 'an unknown date';
    }
    store.dirty = true;
    store.flush();
    const incomplete = store.incomplete === null ? 'The audit log still starts at entry #1: nothing is missing.' : `The audit log no longer starts at entry #1: no use before ${store.incomplete} is known, the Allowed page says so.`;
    const built = `rebuilt from ${folded.scanned} audit entries (${folded.damaged} damaged)`;
    if (read.ok) {
      store.warn(`${file} says it covers audit entry #${read.data.throughSeq + 1} but the audit log ends at entry #${(head ?? -1) + 1} (the log was replaced or restored from a backup): the last uses were ${built}. ${incomplete}`);
    } else if (read.kind === 'missing') {
      if (folded.scanned > 0) {
        store.warn(`${file} did not exist (first start with the usage stats): the last uses were ${built}, no use is lost. ${incomplete}`);
      }
    } else {
      store.warn(`${read.message.replace(/: the daemon rebuilds.*$/, '')}: it was ${built}, no use is lost. ${incomplete} Nothing to do; if it happens again, check the disk of ${dirname(file)}`);
    }
    return store;
  }

  get size(): number {
    return this.uses.size;
  }
  get throughSeq(): number {
    return this.through;
  }
  get incompleteBefore(): string | null {
    return this.incomplete;
  }

  /** Epoch seconds of the last use, or undefined. */
  get(source: string, shell: string, text: string): number | undefined {
    return this.uses.get(lastUseKey(source, shell, text));
  }

  /** An `accepted` audit line was written at `seq`: fold it in memory, flush at most every 60 s. Never throws. */
  recordAccepted(entry: Record<string, unknown>, seq: number): void {
    const use = acceptedUseOf(entry);
    if (seq > this.through) {
      this.through = seq;
    }
    if (use !== undefined) {
      const known = this.uses.get(use.key);
      if (known === undefined || use.at > known) {
        this.uses.set(use.key, use.at);
      }
      this.enforceCap();
    }
    this.dirty = true;
    this.schedule();
  }

  private enforceCap(): void {
    while (this.uses.size > LAST_USE_MAX_KEYS) {
      let oldestKey = '';
      let oldest = Number.POSITIVE_INFINITY;
      for (const [k, v] of this.uses) {
        if (v < oldest) {
          oldest = v;
          oldestKey = k;
        }
      }
      this.uses.delete(oldestKey);
      this.markIncomplete(new Date(oldest * 1000).toISOString());
      const day = dayOf(this.now());
      if (this.lastCapWarningDay !== day) {
        this.lastCapWarningDay = day;
        this.warn(`${this.file} holds more than ${LAST_USE_MAX_KEYS} distinct allowed commands: the one used longest ago (last use ${new Date(oldest * 1000).toISOString()}) was dropped, and the Allowed page says "no use known" before that date for the entries it no longer finds. Remove commands that are no longer allowed (\`machine policy\`) to keep the history of the others`);
      }
    }
  }

  private markIncomplete(iso: string): void {
    if (this.incomplete === null || Date.parse(iso) > Date.parse(this.incomplete) || Number.isNaN(Date.parse(this.incomplete))) {
      this.incomplete = iso;
    }
  }

  private schedule(): void {
    const wait = this.lastFlushAt + LAST_USE_FLUSH_MS - this.now();
    if (wait <= 0) {
      this.flush();
      return;
    }
    if (this.timer === undefined) {
      this.timer = this.setTimer(() => {
        this.timer = undefined;
        this.flush();
      }, wait);
    }
  }

  /** Write the file when there is something to write. Returns false (and warns once per cause) when the write failed; the data stays in memory and in the journal. */
  flush(): boolean {
    if (this.timer !== undefined) {
      this.clearTimer(this.timer);
      this.timer = undefined;
    }
    if (!this.dirty) {
      return true;
    }
    const cutoff = this.now() - LAST_USE_MAX_AGE_DAYS * 86_400_000;
    for (const [k, v] of this.uses) {
      if (v * 1000 < cutoff) {
        this.uses.delete(k);
        this.markIncomplete(new Date(cutoff).toISOString());
      }
    }
    this.lastFlushAt = this.now();
    const uses: Record<string, number> = Object.create(null) as Record<string, number>;
    for (const [k, v] of this.uses) uses[k] = v;
    const data: LastUseData = { v: LAST_USE_VERSION, throughSeq: this.through, incompleteBefore: this.incomplete, uses };
    try {
      writeFileAtomic(this.file, `${JSON.stringify(data)}\n`, 0o600);
      this.dirty = false;
      this.lastFlushWarning = '';
      return true;
    } catch (e) {
      const text = `cannot write ${this.file} (${(e as Error).message}): the last use of the allowed commands is kept in memory and rebuilt from the audit log at the next daemon start, no use is lost and no command is affected. Fix: free disk space or the permissions of ${dirname(this.file)}`;
      if (text !== this.lastFlushWarning) {
        this.lastFlushWarning = text;
        this.warn(text);
      }
      return false;
    }
  }

  /** Flush at shutdown. */
  close(): void {
    this.flush();
  }
}
