import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runCommand } from './run.js';

// `extraEnv` (D-LOG-12): the variables the daemon itself sets for a replicated command (MACHINE_LOG_*). They are added AFTER the allow-list scrub of the daemon
// environment, so a secret of the daemon still never reaches the child. A REAL child process: node writes its environment to a file under .claude/tmp/distrun/.

const AREA = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.claude/tmp/distrun/exec-env');
const shell = process.platform === 'win32' ? 'cmd' : 'sh';

describe('runCommand extraEnv', () => {
  it('reaches the child next to the scrubbed environment; a daemon secret does not', async () => {
    mkdirSync(AREA, { recursive: true });
    const script = join(AREA, 'probe.cjs');
    const out = join(AREA, 'env-out.json');
    rmSync(out, { force: true });
    writeFileSync(script, `const fs = require('node:fs'); const keys = Object.keys(process.env).filter((k) => k.startsWith('MACHINE_')); const o = {}; for (const k of keys) o[k] = process.env[k]; fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(o));`);
    const sourceEnv = { ...process.env, MACHINE_SECRET_TEST: 'leak', MACHINE_LOG_INDEX: 'from-daemon-env' };
    const r = await runCommand({
      shell,
      command: `"${process.execPath}" "${script}"`,
      timeoutMs: 30_000,
      maxOutputBytes: 10_000,
      env: sourceEnv,
      extraEnv: { MACHINE_LOG_INDEX: '7', MACHINE_LOG_PROPOSER: 'p-uuid', MACHINE_LOG_CATCHUP: '1' },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ MACHINE_LOG_INDEX: '7', MACHINE_LOG_PROPOSER: 'p-uuid', MACHINE_LOG_CATCHUP: '1' });
  });
});
