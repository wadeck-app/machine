import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyAck,
  assertOutboxState,
  emptyOutbox,
  enqueueOutbox,
  markAttempts,
  removeFromOutbox,
  scheduleOutbox,
  type Json,
  type OutboxEntry,
  type OutboxState,
  type SignedAppMessage,
  type SignedAppMessageAck,
} from '@wadeck-app/machine-core';
import { writeFileAtomic } from './fsutil.js';

// Outbox of app-messages (`<configDir>/app-message-outbox.json`, distributed-mode.md plan step 2). A message waits until the addressee's signed ack or its
// expiry. The scheduling is pure (machine-core appMessageOutbox.ts); this class loads, writes atomically and writes the audit lines. The file holds the
// signed message with its payload SEALED (not a secret); audit lines never hold payload (hard rule 8). Not wired into the daemon or carriers yet.

export const appMessageOutboxFile = (configDir: string): string => join(configDir, 'app-message-outbox.json');

export interface OutboxAuditSink {
  write(entry: Record<string, Json>): void;
}

export interface AppMessageOutboxOptions {
  /** Epoch seconds. */
  now: () => number;
  audit: OutboxAuditSink;
}

export type AckResult = { outcome: 'acked' } | { outcome: 'unknown-message' } | { outcome: 'refused'; message: string };

export class AppMessageOutboxStore {
  private state: OutboxState = emptyOutbox();

  constructor(
    private readonly file: string,
    private readonly options: AppMessageOutboxOptions,
  ) {
    if (!existsSync(file)) {
      return;
    }
    try {
      this.state = assertOutboxState(JSON.parse(readFileSync(file, 'utf8')));
    } catch (e) {
      throw new Error(
        `${file} is corrupt or invalid (${(e as Error).message}): it holds the app-messages waiting for an ack. It is NOT replaced by an empty one (they would be lost silently). Move it aside once you accept to lose them (the senders must send again)`,
      );
    }
  }

  private save(): void {
    writeFileAtomic(this.file, `${JSON.stringify(this.state)}\n`, 0o600);
  }

  list(): OutboxEntry[] {
    return Object.values(this.state.entries);
  }

  /** Written BEFORE the first send. The same message again is one entry; another message under the same id throws (see `enqueueOutbox`). */
  enqueue(message: SignedAppMessage): { created: boolean } {
    const r = enqueueOutbox(this.state, message, this.options.now());
    if (r.created) {
      this.state = r.state;
      this.save();
    }
    return { created: r.created };
  }

  /** `resolveKey`: the registered identity public key of a machine. A valid ack of the addressee removes the message. */
  ack(ack: SignedAppMessageAck, resolveKey: (uuid: string) => string | undefined): AckResult {
    const r = applyAck(this.state, ack, resolveKey);
    if (r.outcome === 'acked') {
      this.state = r.state;
      this.save();
      this.options.audit.write({ event: 'app-message-acked', id: r.entry.id, topic: r.entry.topic, to: r.entry.to, attempts: r.entry.attempts });
      return { outcome: 'acked' };
    }
    return r.outcome === 'refused' ? { outcome: 'refused', message: r.message } : { outcome: 'unknown-message' };
  }

  /** Removes what passed its `notAfter`, one audit line each (id, topic, addressee, size, attempts: never the payload). Writes the audit BEFORE the removal is saved. */
  sweep(): { expired: OutboxEntry[] } {
    const { expired } = scheduleOutbox(this.state, this.options.now());
    if (expired.length === 0) {
      return { expired };
    }
    for (const e of expired) {
      this.options.audit.write({ event: 'app-message-expired', id: e.id, topic: e.topic, to: e.to, size: e.size, attempts: e.attempts, notAfter: e.notAfter });
    }
    this.state = removeFromOutbox(this.state, expired.map((e) => e.id));
    this.save();
    return { expired };
  }

  /** What to (re)send or hand to a carrier now (expired messages are swept first). The caller sends, then calls `markSent`. */
  due(): OutboxEntry[] {
    this.sweep();
    return scheduleOutbox(this.state, this.options.now()).send;
  }

  /** Removes messages that were not delivered and must not be retried (the caller says so: nothing is audited here). */
  drop(ids: readonly string[]): void {
    this.state = removeFromOutbox(this.state, ids);
    this.save();
  }

  /** Records that the messages were offered (to the peer or to a carrier): the next offer waits longer. Not an ack. */
  markSent(ids: readonly string[]): void {
    this.state = markAttempts(this.state, ids, this.options.now());
    this.save();
  }
}
