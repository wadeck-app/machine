import { execFile } from 'node:child_process';
import { parseConnectionProfiles, type CategoryRead } from '@wadeck-app/machine-core';

// Windows network category (lan-discovery.md 7.1): `Get-NetConnectionProfile`, read-only, no elevation, about 0.3 s. A hidden child process (no
// visible window), cached 30 s. Anything that goes wrong is reported as `unknown` WITH the cause: such an interface is never treated as private.

const CACHE_MS = 30_000;
const COMMAND = 'Get-NetConnectionProfile | Select-Object InterfaceAlias,NetworkCategory | ConvertTo-Json -Compress';

export type RunCommand = (file: string, args: string[]) => Promise<string>;

const realRun: RunCommand = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });

export function createCategoryReader(o: { platform: NodeJS.Platform; run?: RunCommand; now: () => number }): () => Promise<CategoryRead> {
  if (o.platform !== 'win32') {
    return async () => ({ kind: 'undetectable' });
  }
  const run = o.run ?? realRun;
  let cached: { at: number; value: CategoryRead } | undefined;
  return async () => {
    if (cached !== undefined && o.now() - cached.at < CACHE_MS) {
      return cached.value;
    }
    let value: CategoryRead;
    try {
      value = { kind: 'known', byAlias: parseConnectionProfiles(await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', COMMAND])) };
    } catch (e) {
      value = { kind: 'unknown', cause: `${(e as Error).message}; the network category cannot be read, so no interface is treated as private: run machine discovery enable to force it` };
    }
    cached = { at: o.now(), value };
    return value;
  };
}
