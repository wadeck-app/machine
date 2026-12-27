import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRemoteCache, remoteCacheToJson, unusableRemoteCache, type RemoteCacheData } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from './fsutil.js';

// <configDir>/remote-requests-cache.json: the last successful read of the requests and sets of each peer, with its time (MACH-250). The Requests page lists it as "as of <time>" when
// the peer does not answer. Same conventions as allow-sets.json: atomic at 0600, a damaged file refused loudly with the fix. NO secret and nothing that grants a right.

export const remoteCacheFile = (configDir: string): string => join(configDir, 'remote-requests-cache.json');

/** Every cached read. No file: none. A damaged file stops the caller (the error names the file and the fix). */
export function readRemoteCache(configDir: string): RemoteCacheData {
  const file = remoteCacheFile(configDir);
  if (!existsSync(file)) {
    return { v: 1, peers: {} };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw unusableRemoteCache('not valid JSON');
  }
  return parseRemoteCache(raw);
}

/** One atomic read-change-write. */
export function transactRemoteCache<T>(configDir: string, change: (data: RemoteCacheData) => { data: RemoteCacheData; changed: boolean; result: T }): T {
  const file = remoteCacheFile(configDir);
  return withFileLock(file, () => {
    const outcome = change(readRemoteCache(configDir));
    if (outcome.changed) {
      writeFileAtomic(file, `${JSON.stringify(remoteCacheToJson(outcome.data))}\n`, 0o600);
    }
    return outcome.result;
  });
}
