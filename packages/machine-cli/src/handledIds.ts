import { existsSync, readFileSync } from 'node:fs';
import { writeFileAtomic } from './fsutil.js';

/**
 * Ids of installed documents kept on disk: the relay keeps no tombstone, so a replayed PUT of an acknowledged id is stored again.
 * When the oldest are forgotten, a replay of such a document is harmless: a peer is imported again identically (or refused when
 * revoked), a policy is refused by its version rule, a revocation list only grows.
 */
export const MAX_HANDLED_IDS = 2048;

/** What the paths that deliver a document record into (the peer service gets only this, never the whole set). */
export interface HandledRecorder {
  /** Remembers the id of a document that was verified AND is in force here. Never called for a refused, deferred or waiting document. */
  add(id: string): void;
  /** Writes what was added. Throws, naming the file, when it cannot be written. */
  flush(): void;
}

/**
 * Ids of installed documents, kept on disk (`inbox-state.json`), bounded (oldest forgotten first). ONE instance per daemon is shared by the relay inbox, the
 * direct `deliver-document` frame and the carried documents (carriers.md D-C15), so a copy that arrives by a second path is recognised as already handled.
 * Not a secret. The inbox loop writes once per round with `flush`; the peer service writes right after a delivery.
 */
export class HandledIds implements HandledRecorder {
  private ids: string[] = [];
  private dirty = false;

  constructor(
    private readonly file: string,
    private readonly cap: number = MAX_HANDLED_IDS,
  ) {
    if (!existsSync(file)) {
      return;
    }
    const corrupt = (why: string) =>
      new Error(
        `${file} is corrupt or invalid (${why}): it remembers which documents were already installed (relay inbox, direct and carried deliveries). Delete it to start again; a replayed document is then looked at again (the policy version and registration serial rules still apply)`,
      );
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw corrupt('not valid JSON');
    }
    const o = raw as { v?: unknown; ids?: unknown } | null;
    if (typeof o !== 'object' || o === null || o.v !== 1 || !Array.isArray(o.ids) || !o.ids.every((i) => typeof i === 'string')) {
      throw corrupt('unexpected shape');
    }
    this.ids = (o.ids as string[]).slice(-cap);
  }

  get path(): string {
    return this.file;
  }

  has(id: string): boolean {
    return this.ids.includes(id);
  }

  add(id: string): void {
    if (this.has(id)) {
      return;
    }
    this.ids.push(id);
    if (this.ids.length > this.cap) {
      this.ids.splice(0, this.ids.length - this.cap);
    }
    this.dirty = true;
  }

  flush(): void {
    if (!this.dirty) {
      return;
    }
    writeFileAtomic(this.file, `${JSON.stringify({ v: 1, ids: this.ids })}\n`, 0o644);
    this.dirty = false;
  }
}
