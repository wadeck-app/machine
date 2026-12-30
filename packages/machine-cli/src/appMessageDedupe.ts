import { existsSync, readFileSync } from 'node:fs';
import { DEDUPE_MAX_ENTRIES, abandonConsume, assertDedupeState, beginConsume, emptyDedupe, finishConsume, type DedupeState } from '@wadeck-app/machine-core';
import { writeFileAtomic } from './fsutil.js';

// Persistent dedupe of consumed app-message ids (`<configDir>/app-message-handled.json`, distributed-mode.md plan step 2). The decisions are pure
// (machine-core appMessageDedupe.ts); this class only loads, writes atomically and runs the handler between the two writes. Ids and dates only, no payload,
// no secret. ONE instance per daemon (a second process on the same file would not see the first one's in-flight ids).

export type ConsumeOutcome<T> =
  | { outcome: 'handled'; value: T }
  /** Already consumed (or being consumed right now): the handler did not run. The caller still acks, the sender must stop. */
  | { outcome: 'duplicate' }
  /** A previous run recorded the id and never finished (crash or kill): the handler is NOT run again. The caller reports it, the sender keeps its message until expiry. */
  | { outcome: 'in-doubt' };

export interface AppMessageDedupeOptions {
  /** Epoch seconds. */
  now: () => number;
  /** Tests lower it. */
  cap?: number;
  skewSeconds?: number;
}

export class AppMessageDedupeStore {
  private state: DedupeState = emptyDedupe();
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly file: string,
    private readonly options: AppMessageDedupeOptions,
  ) {
    if (!existsSync(file)) {
      return;
    }
    try {
      this.state = assertDedupeState(JSON.parse(readFileSync(file, 'utf8')));
    } catch (e) {
      throw new Error(
        `${file} is corrupt or invalid (${(e as Error).message}): it remembers which app-messages were already handled. It is NOT replaced by an empty one (every message still in flight would run its handler a second time). Move it aside once you accept that, or restore it from a backup`,
      );
    }
  }

  private save(): void {
    writeFileAtomic(this.file, `${JSON.stringify(this.state)}\n`, 0o600);
  }

  /**
   * The id is written as `started` BEFORE the handler runs, as `done` after. A handler that throws releases the id and the error is rethrown unchanged.
   * A full store (cap of live ids) throws, naming the file: a live id is never forgotten to make room.
   */
  async consume<T>(id: string, notAfter: number, handler: () => T | Promise<T>): Promise<ConsumeOutcome<T>> {
    if (this.inFlight.has(id)) {
      return { outcome: 'duplicate' };
    }
    const begin = beginConsume(this.state, id, notAfter, this.options.now(), { cap: this.options.cap, skewSeconds: this.options.skewSeconds });
    if (begin.decision === 'full') {
      throw new Error(
        `the handled-id store ${this.file} is full (${begin.live} live ids, limit ${this.options.cap ?? DEDUPE_MAX_ENTRIES}): message ${id} was NOT handled and is not acknowledged, its sender keeps it. Raise "maxHandledMessageIds" in app-message-settings.json.Ids leave the store when their message expires;a sender that floods one origin must be revoked or its right removed`,
      );
    }
    if (begin.decision !== 'run') {
      return { outcome: begin.decision };
    }
    this.state = begin.state;
    this.inFlight.add(id);
    try {
      this.save();
      let value: T;
      try {
        value = await handler();
      } catch (e) {
        this.state = abandonConsume(this.state, id);
        this.save();
        throw e;
      }
      this.state = finishConsume(this.state, id);
      this.save();
      return { outcome: 'handled', value };
    } finally {
      this.inFlight.delete(id);
    }
  }
}
