import { accessSync, constants, existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** The PATH text of an environment (Windows spells it `Path`). */
export function pathOf(env: Record<string, string | undefined>): string {
  return env['PATH'] ?? env['Path'] ?? '';
}

/** Where `name` is on the PATH of `env` (PATHEXT on Windows, the executable bit elsewhere), or undefined. Same rule as machine-cli startup.ts. */
export function findOnPath(name: string, env: Record<string, string | undefined>, platform: NodeJS.Platform): string | undefined {
  const folders = pathOf(env).split(delimiter).filter((f) => f.length > 0);
  const extensions = platform === 'win32' ? (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e.length > 0).map((e) => e.toLowerCase()) : [''];
  for (const folder of folders) {
    for (const ext of extensions) {
      const candidate = join(folder, `${name}${ext}`);
      if (!existsSync(candidate)) {
        continue;
      }
      if (platform !== 'win32') {
        try {
          accessSync(candidate, constants.X_OK);
        } catch {
          continue;
        }
      }
      return candidate;
    }
  }
  return undefined;
}
