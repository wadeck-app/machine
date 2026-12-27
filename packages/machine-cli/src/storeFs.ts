import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { StoreEnv, StoreFs } from '@wadeck-app/machine-core';
import { writeFileAtomic } from './fsutil.js';

// Real adapter of the generation store (machine-core `policyGenerations.ts`) on node:fs. All the protocol is in machine-core; this file only maps the calls.

function syncDirectory(dir: string): 'synced' | 'skipped' {
  // Windows cannot open a directory for fsync: SKIPPED, and reported to the caller (a power cut can lose the newest generation entry there, spec 2.7 residual).
  if (process.platform === 'win32') {
    return 'skipped';
  }
  let fd: number | undefined;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
    return 'synced';
  } catch {
    // Some file systems refuse to sync a directory: reported as skipped, never as synced.
    return 'skipped';
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}

export function createNodeStoreFs(): StoreFs {
  return {
    join: (dir, name) => join(dir, name),
    mkdirp: (dir) => void mkdirSync(dir, { recursive: true, mode: 0o700 }),
    list: (dir) => readdirSync(dir),
    readFile: (path) => readFileSync(path, 'utf8'),
    createFileSynced(path, content) {
      // 'wx': exclusive, EEXIST when present.
      const fd = openSync(path, 'wx', 0o600);
      try {
        const data = Buffer.from(content, 'utf8');
        let written = 0;
        while (written < data.length) written += writeSync(fd, data, written);
        fsyncSync(fd);
      } catch (e) {
        closeSync(fd);
        try {
          unlinkSync(path);
        } catch {
          // Left for the stale-temp sweep.
        }
        throw e;
      }
      closeSync(fd);
    },
    writeFileAtomic: (path, content) => writeFileAtomic(path, content, 0o644),
    link: (existing, target) => linkSync(existing, target),
    unlink: (path) => unlinkSync(path),
    mtimeMs: (path) => statSync(path).mtimeMs,
    syncDir: syncDirectory,
  };
}

const sleepSync = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function createNodeStoreEnv(): StoreEnv {
  return {
    nowMs: () => Date.now(),
    // pid AND random: the daemon and the CLI can share a pid.
    unique: () => `${process.pid}.${randomBytes(6).toString('hex')}`,
    sleep: sleepSync,
  };
}
