import { filesDone, getErrorMessage, isRecord, type Json, parseAttachments } from '@wadeck-app/machine-core';
import { listActors, readActorState } from '../log/actorStore.js';
import type { LogSettings } from '../log/logSettings.js';
import { FileFilesDoneStore, FilePendingStore } from '../log/logStores.js';
import type { BlobStore } from './blobStore.js';

// The purge of the attachment store (attachments.md section 6) as the daemon runs it: what is pinned and what each machine has ended, read from the files of this machine.
// The rules themselves are `purgePlan` and `filesDone` of machine-core.

export interface BlobSweeperDeps {
  configDir: string;
  store: Pick<BlobStore, 'entries' | 'sweep' | 'has' | 'partOffset'>;
  /** The applied cursor of the log. */
  applied: () => number;
  /** Every registered, non-revoked machine but this one, left-aside included. */
  peers: () => string[];
  settings: () => LogSettings;
  audit: (record: Record<string, Json>) => void;
  log: (line: string) => void;
}

export type Room =
  | { ok: true }
  /** `holding`: what each queue keeps in the store, by the id at its head. */
  | { ok: false; incomingBytes: number; maxBytes: number; holding: { actor: string; id: string; bytes: number }[] };

export interface BlobSweeper {
  /** Keeps these files while a submit is in progress; returns the release. */
  hold: (hashes: readonly string[]) => () => void;
  /**
   * Evicts what can be to take these files (spec section 6). With `head`, the files are those of the head of that queue: queued files of other messages give way,
   * except those of another head that is complete. Without it, no queued file is touched.
   */
  makeRoom: (files: readonly { sha256: string; size: number }[], head?: { actor: string }) => Room;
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
  const queues = () =>
    listActors(deps.configDir).flatMap((actor) => {
      const state = readActorState(deps.configDir, actor);
      return state === undefined ? [] : [state];
    });
  const queued = () => queues().flatMap((q) => q.items);
  const holds = new Set<readonly string[]>();
  const filesOf = (items: ReturnType<typeof queued>): string[] => items.flatMap((m) => (m.attachments ?? []).map((a) => a.sha256));

  /** The files of these queued messages, and of a submit of this machine in progress or not yet applied. */
  const pinned = (items: ReturnType<typeof queued>): Set<string> => {
    const pins = new Set([...filesOf(items), ...[...holds].flat()]);
    for (const record of new FilePendingStore(deps.configDir).read()) {
      const args = record.state === 'pending' ? (record.command as { args?: unknown }).args : undefined;
      const parsed = isRecord(args) && args['attachments'] !== undefined ? parseAttachments(args['attachments']) : undefined;
      if (parsed?.ok) {
        for (const a of parsed.attachments) pins.add(a.sha256);
      }
    }
    return pins;
  };

  const purge = (items: ReturnType<typeof queued>, pins: Set<string>, incomingBytes: number, soft?: Set<string>): void => {
    const settings = deps.settings();
    const done = peerStore.read();
    const before = new Map(deps.store.entries().map((f) => [f.sha256, f.size]));
    const plan = deps.store.sweep({
      pinned: pins,
      ...(soft === undefined ? {} : { soft }),
      ownDone: filesDone(deps.applied(), items),
      peerDone: deps.peers().map((uuid) => done[uuid]),
      keepDays: settings.attachmentKeepDays,
      maxBytes: settings.attachmentStoreMaxBytes,
      incomingBytes,
    });
    for (const { sha256, reason } of plan.remove) {
      deps.audit({ event: 'attachment-purged', sha256, size: before.get(sha256) as number, reason });
    }
  };

  const sweep = (): void => {
    try {
      const items = queued();
      purge(items, pinned(items), 0);
    } catch (e) {
      deps.log(`[warn] attachments: the purge did not run, no file is deleted: ${getErrorMessage(e)}`);
    }
  };

  const present = (sha256: string): boolean => deps.store.has(sha256) || deps.store.partOffset(sha256) > 0;

  const makeRoom: BlobSweeper['makeRoom'] = (files, head) => {
    const all = queues();
    const items = all.flatMap((q) => q.items);
    const unique = [...new Map(files.map((f) => [f.sha256, f])).values()];
    let pins = pinned(items);
    let soft: Set<string> | undefined;
    if (head !== undefined) {
      const heads = all.flatMap((q) => {
        const first = q.items[0];
        const kept = first !== undefined && (q.actor === head.actor || filesOf([first]).every((sha256) => deps.store.has(sha256)));
        return kept ? [first] : [];
      });
      pins = pinned(heads);
      soft = new Set(filesOf(items).filter((sha256) => !pins.has(sha256)));
    }
    const incomingBytes = unique.reduce((sum, f) => sum + (present(f.sha256) ? 0 : f.size), 0);
    const { attachmentStoreMaxBytes: maxBytes } = deps.settings();
    const total = unique.reduce((sum, f) => sum + f.size, 0);
    const sizes = new Map(deps.store.entries().map((f) => [f.sha256, f.size]));
    const wanted = new Set(unique.map((f) => f.sha256));
    const keptBytes = [...pins].reduce((sum, sha256) => sum + (!wanted.has(sha256) && present(sha256) ? (sizes.get(sha256) ?? 0) : 0), 0);
    const ownBytes = unique.reduce((sum, f) => sum + (present(f.sha256) ? f.size : 0), 0);
    // `hopeless` for the store too: nothing is evicted for files that cannot fit
    if (total > maxBytes || (incomingBytes > 0 && keptBytes + ownBytes + incomingBytes > maxBytes)) {
      const holding = all.flatMap((q) => {
        const first = q.items[0];
        const bytes = [...new Set(filesOf(q.items))].reduce((sum, sha256) => sum + (pins.has(sha256) && !wanted.has(sha256) && present(sha256) ? (sizes.get(sha256) ?? 0) : 0), 0);
        return first === undefined || bytes === 0 ? [] : [{ actor: q.actor, id: first.id, bytes }];
      });
      return { ok: false, incomingBytes: total, maxBytes, holding };
    }
    purge(items, pins, incomingBytes, soft);
    return { ok: true };
  };

  return {
    hold(hashes) {
      const entry = [...hashes];
      holds.add(entry);
      return () => void holds.delete(entry);
    },
    makeRoom,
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
