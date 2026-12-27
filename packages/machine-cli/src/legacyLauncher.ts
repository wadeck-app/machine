import * as nodeFs from 'node:fs';
import { join } from 'node:path';

// What release 2 of the removal of the Go launchers (decision 127) keeps of the launcher: the recognition and the safe removal of what releases before
// decision 126 left on a machine, <configDir>/bin/<stamp>/ (staged exe, wscript wrapper, junction). Nothing is staged or run from here any more.

/** Package prefix of the old per-platform launcher packages (`@wadeck-app/machine-cli-<os>-<arch>`): only to NAME a leftover in `self-check`. */
const LEGACY_PACKAGE_PREFIX = '@wadeck-app/machine-cli-';

/** Name of the old launcher package of a platform key (`win32-x64`...). */
export function legacyPlatformPackageName(key: string): string {
  return `${LEGACY_PACKAGE_PREFIX}${key}`;
}

/** The subset of node:fs used here. */
export type FsLike = Pick<typeof nodeFs, 'readdirSync' | 'rmSync' | 'lstatSync' | 'unlinkSync' | 'rmdirSync'>;

export interface PruneResult {
  removed: string[];
  /** Stamps that could not be removed (a running image cannot be deleted on Windows): retried at the next enable. */
  skipped: string[];
  /** Among `skipped`: folders that lost files before the failure (the launcher in them may no longer start; they are not repaired, only removed at the next run). Absent when none. */
  partial?: string[];
  /** Entries of `bin` that are not a staged folder (a user folder, a file, a link): left alone. Absent when none. */
  foreign?: string[];
  /** `bin` itself could not be handled (a link, not a folder, unreadable): nothing was removed. Cause and fix. Absent when fine. */
  problem?: string;
}

/** What a staged folder is called: the version of the platform package (the rule that named the folders of the old releases). */
const STAGED_STAMP = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/;

/** Removes every link (symlink, Windows junction) under `dir` WITHOUT following it, so that a recursive removal afterwards cannot reach its target. */
function unlinkLinks(dir: string, fs: FsLike): void {
  for (const name of fs.readdirSync(dir)) {
    const path = join(dir, name);
    const stat = fs.lstatSync(path);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(path);
    } else if (stat.isDirectory()) {
      unlinkLinks(path, fs);
    }
  }
}

/** Number of entries under `dir`, links counted but not followed. undefined when it cannot be read. */
function countEntries(dir: string, fs: FsLike): number | undefined {
  try {
    let n = 0;
    for (const name of fs.readdirSync(dir)) {
      n += 1;
      const path = join(dir, name);
      // lstat never follows: a link counts as one entry and is not entered.
      if (fs.lstatSync(path).isDirectory()) {
        n += countEntries(path, fs) ?? 0;
      }
    }
    return n;
  } catch {
    return undefined;
  }
}

/**
 * Removes the staged folders of every stamp but `keepStamp`: only real folders named like a stamp (anything else is `foreign`, left alone),
 * never through a link (`bin` itself a link: refused with a `problem`; a link inside a staged folder, such as the Windows `node_modules` junction
 * of older releases, is unlinked first so the recursive removal cannot reach what it points to). A failure is reported in `skipped`, never raised.
 */
export function pruneStaged(configDir: string, keepStamp: string, fs: FsLike = nodeFs): PruneResult {
  const result: PruneResult = { removed: [], skipped: [] };
  const binDir = join(configDir, 'bin');
  let entries: nodeFs.Dirent[];
  try {
    const stat = fs.lstatSync(binDir);
    if (stat.isSymbolicLink()) {
      result.problem = `${binDir} is a link, so nothing in it was removed (a removal could reach what it points to): delete the link yourself if the staged launchers of an older release are not needed, then run \`machine startup enable\` again`;
      return result;
    }
    if (!stat.isDirectory()) {
      result.problem = `${binDir} is not a folder, so it was left alone: delete or rename it if it is not yours to keep, then run \`machine startup enable\` again`;
      return result;
    }
    entries = fs.readdirSync(binDir, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return result;
    }
    result.problem = `cannot read ${binDir} (${(e as Error).message}): the staged launchers of an older release were not removed. Check its permissions, then run \`machine startup enable\` again`;
    return result;
  }
  const foreign: string[] = [];
  const partial: string[] = [];
  for (const entry of entries) {
    if (entry.name === keepStamp) {
      continue;
    }
    if (!entry.isDirectory() || !STAGED_STAMP.test(entry.name)) {
      foreign.push(entry.name);
      continue;
    }
    const folder = join(binDir, entry.name);
    const before = countEntries(folder, fs);
    try {
      unlinkLinks(folder, fs);
      fs.rmSync(folder, { recursive: true });
      result.removed.push(entry.name);
    } catch {
      result.skipped.push(entry.name);
      const after = countEntries(folder, fs);
      // Unreadable now (undefined) cannot be told from "emptied": counted as partial, the safe reading.
      if (before !== undefined && (after === undefined || after < before)) {
        partial.push(entry.name);
      }
    }
  }
  if (partial.length > 0) {
    result.partial = partial;
  }
  if (foreign.length > 0) {
    result.foreign = foreign;
  }
  return result;
}
