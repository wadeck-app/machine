import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CarryStore, type CarryRestoreReport } from '@wadeck-app/machine-core';
import { renameWithRetry, writeFileAtomic } from './fsutil.js';

// Persistence of the carry store (carriers.md WP-6, D-C2, D-C19): `carry.json` holds the sealed, admin-signed documents this machine keeps for other machines, the
// signed acks and the evicted ids. It holds nothing secret and is re-verified entry by entry at every load, so an edit by a same-user process loses the edited
// entries. The store itself is in machine-core (no I/O); this file is the thin disk part.

export const CARRY_FILE = 'carry.json';
/** The file version this build reads and writes. A newer one is left untouched (a downgrade must not destroy held documents). */
export const CARRY_FILE_VERSION = 1;
/** Writes are coalesced: a burst of `carry-put` frames is one write. */
export const CARRY_SAVE_DELAY_MS = 1000;

export interface CarryFileFs {
  exists(path: string): boolean;
  /** Throws when the file cannot be read. */
  read(path: string): string;
  /** Replaces the file in one step (temp file, then rename): a crash leaves the old or the new content, never half. */
  writeAtomic(path: string, content: string, mode: number): void;
  /** Replaces the target when it exists. */
  rename(from: string, to: string): void;
}

export const nodeCarryFs: CarryFileFs = {
  exists: (path) => existsSync(path),
  read: (path) => readFileSync(path, 'utf8'),
  writeAtomic: (path, content, mode) => writeFileAtomic(path, content, mode),
  rename: (from, to) => renameWithRetry(from, to),
};

export interface CarryFileTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface CarryFileOptions {
  configDir: string;
  /** Default: the real file system. */
  fs?: CarryFileFs;
  /** Epoch seconds. */
  now: () => number;
  /** The pinned admin public key, undefined while this machine is not enrolled. */
  adminPublicKey: () => string | undefined;
  /** The identity key of a machine this one trusts (checks the acks), undefined when unknown. */
  identityKeyOf: (uuid: string) => string | undefined;
  isKnownAddressee: (uuid: string) => boolean;
  isRevokedAddressee: (uuid: string) => boolean;
  /** One line per call. Warnings start with `[warn]`. */
  log: (line: string) => void;
  timer?: CarryFileTimer;
}

export type CarryOpened =
  | {
      status: 'ready';
      store: CarryStore;
      /** What the load dropped; undefined when there was no file (or it was damaged and moved aside). */
      report: CarryRestoreReport | undefined;
      /** The store changed: it is written after a short delay, once for a burst of changes. Never throws. */
      save: () => void;
      /** Writes now what is pending (daemon stop). Never throws: a failure is logged and retried at the next flush. */
      flush: () => void;
    }
  /** This machine holds nothing for others in this run; the file is not touched. `message` is the warning, with the fix. */
  | { status: 'off'; reason: 'newer-version' | 'not-enrolled'; message: string };

/** Causes of a dropped entry that are plain aging, not a sign of trouble. */
const ROUTINE = /^(expired|ack expired|duplicate)\b/;
const countOf = (cause: string): number => Number(/\((\d+)\)$/.exec(cause)?.[1] ?? 1);

/**
 * Opens the carry store from `carry.json`. A missing file is an empty store. A damaged file (not JSON, not a snapshot, no valid version) is moved to
 * `carry.json.bad` and said; if it cannot be moved this throws, because an empty store would overwrite it. A newer file version, or no pinned admin key (nothing
 * can be verified), gives `off` and the file is never written. Dropped entries are counted per cause and said (expired ones as a plain line).
 */
export function openCarryStore(o: CarryFileOptions): CarryOpened {
  const fs = o.fs ?? nodeCarryFs;
  const file = join(o.configDir, CARRY_FILE);
  const bad = `${file}.bad`;
  const warn = (line: string): string => {
    o.log(`[warn] ${line}`);
    return line;
  };

  const adminPublicKey = o.adminPublicKey();
  if (adminPublicKey === undefined) {
    return { status: 'off', reason: 'not-enrolled', message: warn(`carry: this machine has not pinned an admin key yet, so it cannot verify documents and holds none for other machines; finish \`machine join\`, then restart the daemon (${file} is left untouched)`) };
  }

  const store = new CarryStore({ isKnownAddressee: o.isKnownAddressee, isRevokedAddressee: o.isRevokedAddressee, now: o.now });
  let report: CarryRestoreReport | undefined;

  if (fs.exists(file)) {
    const damaged = (why: string): void => {
      try {
        fs.rename(file, bad);
      } catch (e) {
        throw new Error(`carry: ${file} is damaged (${why}) and cannot be moved to ${bad} (${(e as Error).message}): move or delete it by hand, then restart the daemon (an empty store would overwrite it)`);
      }
      warn(`carry: ${file} is damaged (${why}): moved to ${bad}; this machine holds no documents for other machines until they are handed over again (the admin machine can send them again with \`machine admin resend <machine>\`)`);
    };
    let data: unknown;
    let failure: string | undefined;
    try {
      data = JSON.parse(fs.read(file));
    } catch (e) {
      failure = e instanceof SyntaxError ? 'not valid JSON' : `cannot be read: ${(e as Error).message}`;
    }
    if (failure === undefined) {
      const v = (data as { v?: unknown } | null)?.v;
      if (typeof data !== 'object' || data === null || Array.isArray(data)) {
        failure = 'not an object';
      } else if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
        failure = 'no valid "v" version field';
      } else if (v > CARRY_FILE_VERSION) {
        return { status: 'off', reason: 'newer-version', message: warn(`carry: ${file} was written by a newer build (file version ${v}, this build reads version ${CARRY_FILE_VERSION}): it is left untouched and this machine holds no documents for other machines in this run; run \`machine cli update\` on this machine`) };
      }
    }
    if (failure === undefined) {
      try {
        report = store.restore(data, { adminPublicKey, now: o.now() }, o.identityKeyOf);
      } catch (e) {
        failure = (e as Error).message;
      }
    }
    if (failure !== undefined) {
      damaged(failure);
    } else if (report !== undefined && report.dropped > 0) {
      const routine = report.causes.filter((c) => ROUTINE.test(c));
      const trouble = report.causes.filter((c) => !ROUTINE.test(c));
      const routineCount = routine.reduce((n, c) => n + countOf(c), 0);
      if (routineCount > 0) {
        o.log(`carry: ${routineCount} entr${routineCount === 1 ? 'y' : 'ies'} of ${file} dropped at load, as expected (${routine.join(', ')})`);
      }
      if (trouble.length > 0) {
        const n = trouble.reduce((sum, c) => sum + countOf(c), 0);
        warn(`carry: ${n} entr${n === 1 ? 'y' : 'ies'} of ${file} did not verify and ${n === 1 ? 'was' : 'were'} dropped (${trouble.join(', ')}): the file was edited or this machine's directory changed; the documents are held again when their senders hand them over`);
      }
    }
  }

  const timer: CarryFileTimer = o.timer ?? {
    set: (fn, ms) => {
      const handle = setTimeout(fn, ms);
      handle.unref();
      return handle;
    },
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  let dirty = false;
  let pending: unknown;
  let lastFailure: string | undefined;

  const flush = (): void => {
    if (pending !== undefined) {
      timer.clear(pending);
      pending = undefined;
    }
    if (!dirty) {
      return;
    }
    try {
      store.sweep();
      fs.writeAtomic(file, `${JSON.stringify({ v: CARRY_FILE_VERSION, ...store.serialize() })}\n`, 0o600);
      dirty = false;
      if (lastFailure !== undefined) {
        lastFailure = undefined;
        o.log(`carry: ${file} written again`);
      }
    } catch (e) {
      const message = (e as Error).message;
      if (message !== lastFailure) {
        lastFailure = message;
        warn(`carry: cannot write ${file} (${message}): documents held for other machines are not saved and are lost if this daemon stops; check the permissions and the free space of ${o.configDir} (it is tried again at the next change)`);
      }
    }
  };

  const save = (): void => {
    dirty = true;
    if (pending === undefined) {
      pending = timer.set(() => {
        pending = undefined;
        flush();
      }, CARRY_SAVE_DELAY_MS);
    }
  };

  return { status: 'ready', store, report, save, flush };
}
