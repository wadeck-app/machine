import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { killProcessTree, type WithoutDaemonConfig } from '@wadeck-app/shared-updater';
// By path, never the barrel: it would put the whole of machine-core in the updater bundle.
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

type HealthCheck = NonNullable<WithoutDaemonConfig['healthCheck']>;

// The health test of a staged update (MACH-247). shared-updater's default runs `cli version`, which asks the registry (`npm view`) from a temp HOME
// without the user's npm configuration: the scope mapping of @wadeck-app was lost (registry.npmjs.org answers 404) and the 15 s limit expired, so the
// update was refused and not retried for 24 h. This one runs a command that needs no network, and keeps HOME and USERPROFILE: any npm it started
// would read the same registry configuration as the real install. Must NOT import any machine runtime module (updater bundle).

/** What the staged entry is run with: the version is printed before any config, daemon or registry is touched. */
export const HEALTH_ARGS = ['--version'];
const OUTPUT_CAP = 64 * 1024;

/** The environment of the health child: temp config and cache dirs, the updater switched off, the forcing variables dropped; HOME and every npm variable as they are. */
export function healthEnv(base: NodeJS.ProcessEnv, scratch: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    UPDATER_DISABLE: '1',
    XDG_CONFIG_HOME: join(scratch, '.config'),
    XDG_DATA_HOME: join(scratch, '.local', 'share'),
    XDG_CACHE_HOME: join(scratch, '.cache'),
    APPDATA: join(scratch, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(scratch, 'AppData', 'Local'),
  };
  for (const k of ['UPDATER_FORCE', 'UPDATER_MANUAL', 'UPDATER_SELF_CHECK_CMD']) delete env[k];
  return env;
}

const hasToken = (text: string, version: string): boolean => text.split(/[^0-9A-Za-z.+-]+/).includes(version);

export const machineHealthCheck: HealthCheck = async (input) => {
  const scratch = mkdtempSync(join(tmpdir(), 'updater-health-'));
  const env = healthEnv(process.env, scratch);
  try {
    return await new Promise((resolve) => {
      const child = spawn(process.execPath, [input.entry, ...HEALTH_ARGS], { cwd: scratch, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let done = false;
      const finish = (r: { ok: boolean; output: string }): void => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        resolve(r);
      };
      const collect = (c: string): void => {
        if (out.length < OUTPUT_CAP) {
          out += c.slice(0, OUTPUT_CAP - out.length);
        }
      };
      const timer = setTimeout(() => {
        if (child.pid !== undefined) {
          killProcessTree(child.pid);
        }
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({ ok: false, output: `timed out after ${input.timeoutMs}ms running \`${HEALTH_ARGS.join(' ')}\` (process tree stopped). Output so far: ${out}` });
      }, input.timeoutMs);
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', collect);
      child.stderr?.on('data', collect);
      child.on('error', (err) => finish({ ok: false, output: `could not start ${input.entry}: ${getErrorMessage(err)}` }));
      child.on('close', (code, signal) => {
        if (code !== 0) {
          return finish({ ok: false, output: `exit ${code ?? `signal ${signal}`}: ${out}` });
        }
        if (!hasToken(out, input.version)) {
          return finish({ ok: false, output: `exit 0 but the output does not contain the staged version ${input.version} as a whole token: ${out}` });
        }
        finish({ ok: true, output: out });
      });
    });
  } finally {
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch {
      // Temp dir, best effort.
    }
  }
};
