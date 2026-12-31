import { filesDone, getErrorMessage, isRecord, type Json, parseAttachments } from '@wadeck-app/machine-core';
import { listActors, readActorState } from '../log/actorStore.js';
import type { LogSettings } from '../log/logSettings.js';
import { FileFilesDoneStore, FilePendingStore } from '../log/logStores.js';
import type { BlobStore } from './blobStore.js';

// The purge of the attachment store (attachments.md section 6) as the daemon runs it: what is pinned and what each machine has ended, read from the files of this machine.
// The rules themselves are `purgePlan` and `filesDone` of machine-core.

export interface BlobSweeperDeps {
  configDir: string;
  store: Pick<BlobStore, 'entries' | 'sweep'>;
  /** The applied cursor of the log. */
  applied: () => number;
  /** Every registered, non-revoked machine but this one, left-aside included. */
  peers: () => string[];
  settings: () => LogSettings;
  audit: (record: Record<string, Json>) => void;
  log: (line: string) => void;
}

export interface BlobSweeper {
  /** Daemon start: throws, naming the file, on a corrupt index.json or files-done.json; then sweeps. */
  start: () => void;
  /** Never throws: a failure is logged and nothing is deleted. */
  sweep: () => void;
  /** The `done` this machine reports to its peers, `applied` being its applied cursor. */
  done: (applied: number) => number;
  /** A peer reported its `done`: kept, then the store is swept. Never throws. */
  peerDone: (uuid: string, done: number) => void;
}

export function createBlobSweeper(deps: BlobSweeperDeps): BlobSweeper {
  const peerStore = new FileFilesDoneStore(deps.configDir);
  const queued = () => listActors(deps.configDir).flatMap((actor) => readActorState(deps.configDir, actor)?.items ?? []);

  /** The files of a queued message, and of a submit of this machine not yet applied. */
  const pinned = (items: ReturnType<typeof queued>): Set<string> => {
    const pins = new Set(items.flatMap((m) => (m.attachments ?? []).map((a) => a.sha256)));
    for (const record of new FilePendingStore(deps.configDir).read()) {
      const args = record.state === 'pending' ? (record.command as { args?: unknown }).args : undefined;
      const parsed = isRecord(args) && args['attachments'] !== undefined ? parseAttachments(args['attachments']) : undefined;
      if (parsed?.ok) {
        for (const a of parsed.attachments) pins.add(a.sha256);
      }
    }
    return pins;
  };

  const sweep = (): void => {
    try {
      const items = queued();
      const settings = deps.settings();
      const done = peerStore.read();
      const before = new Map(deps.store.entries().map((f) => [f.sha256, f.size]));
      const plan = deps.store.sweep({
        pinned: pinned(items),
        ownDone: filesDone(deps.applied(), items),
        peerDone: deps.peers().map((uuid) => done[uuid]),
        keepDays: settings.attachmentKeepDays,
        maxBytes: settings.attachmentStoreMaxBytes,
        incomingBytes: 0,
      });
      for (const { sha256, reason } of plan.remove) {
        deps.audit({ event: 'attachment-purged', sha256, size: before.get(sha256) as number, reason });
      }
    } catch (e) {
      deps.log(`[warn] attachments: the purge did not run, no file is deleted: ${getErrorMessage(e)}`);
    }
  };

  return {
    start() {
      deps.store.entries();
      peerStore.read();
      sweep();
    },
    sweep,
    done(applied) {
      try {
        return filesDone(applied, queued());
      } catch (e) {
        deps.log(`[warn] attachments: this machine reports no finished message to its peers, which keep their files until age or size: ${getErrorMessage(e)}`);
        return 0;
      }
    },
    peerDone(uuid, done) {
      try {
        const all = peerStore.read();
        if (all[uuid] !== done) {
          peerStore.write({ ...all, [uuid]: done });
        }
      } catch (e) {
        deps.log(`[warn] attachments: the progress of a peer was not kept: ${getErrorMessage(e)}`);
        return;
      }
      sweep();
    },
  };
}
