import { AppMessageOutboxStore, type AppMessageOutboxOptions } from './appMessageOutbox.js';
import { withFileLock } from './fsutil.js';
import type { AppMessageOutboxPort } from './appMessageSend.js';

/** The port plus `drop` (what a best-effort sender needs to take back a message it did not deliver). */
export type DroppableOutbox = AppMessageOutboxPort & Pick<AppMessageOutboxStore, 'drop'>;

// `machine send` (a CLI process) and the flusher of the daemon write the SAME app-message-outbox.json. The store keeps the whole file in memory and rewrites it
// on every change, so two long-lived handles would overwrite each other (a queued message lost). This handle re-reads the file and writes under the file lock on
// EVERY operation: nothing is held in memory between two calls, and the network time of a delivery is never spent inside the lock.

export function reloadingOutbox(file: string, options: AppMessageOutboxOptions): DroppableOutbox {
  const run = <T>(fn: (store: AppMessageOutboxStore) => T): T => withFileLock(file, () => fn(new AppMessageOutboxStore(file, options)));
  return {
    enqueue: (message) => run((s) => s.enqueue(message)),
    list: () => run((s) => s.list()),
    due: () => run((s) => s.due()),
    ack: (ack, resolveKey) => run((s) => s.ack(ack, resolveKey)),
    markSent: (ids) => run((s) => s.markSent(ids)),
    sweep: () => run((s) => s.sweep()),
    drop: (ids) => run((s) => s.drop(ids)),
  };
}
