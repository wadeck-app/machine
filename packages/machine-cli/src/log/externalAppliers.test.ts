import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppliedCommand, LogApplier, LogService } from '../distributeTypes.js';
import { ExternalAppliersError, externalAppliersFile, readExternalAppliers, registerExternalAppliers } from './externalAppliers.js';

// the real-child proof writes under the repo temp area (never the system temp)
const AREA = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../.claude/tmp/distrun/ext-env');
let dir: string;
let tool: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-extapplier-'));
  tool = join(dir, 'tool-applier');
  mkdirSync(tool, { recursive: true });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// The tool: appends the stdin JSON to <tool>/seen.log, then behaves as args[0] says.
const SCRIPT = `
const fs = require('node:fs');
const mode = process.argv[3];
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  fs.appendFileSync(process.argv[2], input + '\\n');
  if (mode === 'ok') console.log(JSON.stringify({ ok: true }));
  else if (mode === 'refuse') console.log(JSON.stringify({ ok: false, cause: 'no such task', fix: 'create it first' }));
  else if (mode === 'exit3') { console.error('boom first line\\nsecond line'); process.exit(3); }
  else if (mode === 'garbage') console.log('not json');
  else if (mode === 'twolines') { console.log(JSON.stringify({ ok: true })); console.log(JSON.stringify({ ok: true })); }
  else if (mode === 'flood') process.stdout.write('x'.repeat(100000));
  else if (mode === 'hang') setTimeout(() => {}, 60000);
  else if (mode === 'logenv') {
    const o = {};
    for (const k of Object.keys(process.env)) if (k.startsWith('MACHINE_')) o[k] = process.env[k];
    fs.writeFileSync(process.argv[4], JSON.stringify(o));
    console.log(JSON.stringify({ ok: true }));
  } else if (mode === 'env') console.log(JSON.stringify(process.env.MACHINE_SECRET_TEST === undefined ? { ok: true } : { ok: false, cause: 'secret leaked', fix: 'x' }));
});
`;
const seen = (): AppliedCommand[] => {
  try {
    return readFileSync(join(tool, 'seen.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as AppliedCommand);
  } catch {
    return [];
  }
};
const cmd = (index: number, over: Partial<AppliedCommand> = {}): AppliedCommand => ({ index, proposalId: `p${index}`, origin: 'uuid-a', proposer: 'uuid-p', self: 'uuid-b', catchup: false, at: 1000 + index, topic: 'demo', args: { n: index }, ...over });

function write(mode: string, extra: Record<string, unknown> = {}, top: Record<string, unknown> = {}): void {
  writeFileSync(join(tool, 'tool.js'), SCRIPT);
  writeFileSync(externalAppliersFile(dir), JSON.stringify({ v: 1, ...top, appliers: { demo: { command: process.execPath, args: [join(tool, 'tool.js'), join(tool, 'seen.log'), mode], ...extra } } }));
}
function applier(): LogApplier {
  let got: LogApplier | undefined;
  const service = { registerApplier: (t: string, a: LogApplier) => (t === 'demo' ? (got = a) : undefined) } as unknown as LogService;
  registerExternalAppliers(service, dir);
  if (got === undefined) throw new Error('demo not registered');
  return got;
}

describe('log-appliers.json', () => {
  it('is optional: no file registers nothing', () => {
    expect(readExternalAppliers(dir)).toEqual([]);
  });
  it('refuses a relative command, naming the file and the fix', () => {
    writeFileSync(externalAppliersFile(dir), JSON.stringify({ v: 1, appliers: { demo: { command: 'tool', args: [] } } }));
    expect(() => readExternalAppliers(dir)).toThrow(ExternalAppliersError);
    expect(() => readExternalAppliers(dir)).toThrow(/log-appliers\.json.*absolute.*Fix/s);
  });
  it('refuses a missing executable, a bad topic, an unknown field, bad json and a non string argv', () => {
    const w = (o: unknown): void => writeFileSync(externalAppliersFile(dir), typeof o === 'string' ? o : JSON.stringify(o));
    w({ v: 1, appliers: { demo: { command: join(dir, 'nope.exe'), args: [] } } });
    expect(() => readExternalAppliers(dir)).toThrow(/does not exist/);
    w({ v: 1, appliers: { 'Bad Topic': { command: process.execPath, args: [] } } });
    expect(() => readExternalAppliers(dir)).toThrow(/topic/);
    w({ v: 1, appliers: { demo: { command: process.execPath, args: [], shell: true } } });
    expect(() => readExternalAppliers(dir)).toThrow(/unknown field "shell"/);
    w('{nope');
    expect(() => readExternalAppliers(dir)).toThrow(/not valid JSON/);
    w({ v: 1, appliers: { demo: { command: process.execPath, args: [1] } } });
    expect(() => readExternalAppliers(dir)).toThrow(/args/);
    w({ v: 1, appliers: { demo: { command: process.execPath, args: [], timeoutMs: 0 } } });
    expect(() => readExternalAppliers(dir)).toThrow(/timeoutMs/);
  });
  it('refuses the internal topic "cmd" of the replicated alias commands (D-LOG-12), naming the verb to use', () => {
    writeFileSync(externalAppliersFile(dir), JSON.stringify({ v: 1, appliers: { cmd: { command: process.execPath, args: [] } } }));
    expect(() => readExternalAppliers(dir)).toThrow(/reserved.*machine distribute -- <command>/s);
  });
  it('refuses a topic of the log itself or of an in-process tool', () => {
    writeFileSync(externalAppliersFile(dir), JSON.stringify({ v: 1, appliers: { note: { command: process.execPath, args: [] } } }));
    expect(() => readExternalAppliers(dir)).toThrow(/reserved/);
  });
});

describe('external applier (real child process)', () => {
  it('runs the tool once per command, in order, with the command on stdin', async () => {
    write('ok');
    const a = applier();
    await a.apply(cmd(1));
    await a.apply(cmd(2));
    expect(seen().map((c) => c.index)).toEqual([1, 2]);
    expect(seen()[0]).toEqual(cmd(1));
    // the proposer (authenticated by the ballot) travels next to the forgeable origin
    expect(seen()[0]).toMatchObject({ proposer: 'uuid-p', origin: 'uuid-a' });
  });
  it('a refusal on stdout (ok:false) fails with the cause and the fix of the tool', async () => {
    write('refuse');
    await expect(applier().apply(cmd(1))).rejects.toThrow(/no such task.*create it first/s);
  });
  it('a non-zero exit fails with the first stderr line only', async () => {
    write('exit3');
    const e = await Promise.resolve(applier().apply(cmd(1))).catch((x: Error) => x);
    expect((e as Error).message).toMatch(/exit code 3.*boom first line/s);
    expect((e as Error).message).not.toContain('second line');
  });
  it('a timeout kills the tool and fails naming the setting', async () => {
    write('hang', { timeoutMs: 400 });
    await expect(applier().apply(cmd(1))).rejects.toThrow(/timed out after 400 ms.*timeoutMs/s);
  });
  it('the default timeout is a setting of the file', async () => {
    write('hang', {}, { defaultTimeoutMs: 300 });
    await expect(applier().apply(cmd(1))).rejects.toThrow(/timed out after 300 ms/);
  });
  it('a malformed answer fails (not json, two lines, oversized)', async () => {
    for (const mode of ['garbage', 'twolines']) {
      write(mode);
      await expect(applier().apply(cmd(1))).rejects.toThrow(/answer/);
    }
    write('flood', {}, { maxOutputBytes: 1000 });
    await expect(applier().apply(cmd(1))).rejects.toThrow(/more than 1000 bytes/);
  });
  it('the child gets no environment variable of the daemon beyond the minimal set', async () => {
    process.env['MACHINE_SECRET_TEST'] = 'x';
    try {
      write('env');
      await applier().apply(cmd(1));
    } finally {
      delete process.env['MACHINE_SECRET_TEST'];
    }
  });
  it('a REAL child started without a shell (node.exe <script>) gets MACHINE_LOG_* in its environment and nothing else of the daemon', async () => {
    const out = join(AREA, 'ext-env-out.json');
    mkdirSync(AREA, { recursive: true });
    rmSync(out, { force: true });
    writeFileSync(join(tool, 'tool.js'), SCRIPT);
    writeFileSync(externalAppliersFile(dir), JSON.stringify({ v: 1, appliers: { demo: { command: process.execPath, args: [join(tool, 'tool.js'), join(tool, 'seen.log'), 'logenv', out] } } }));
    process.env['MACHINE_SECRET_TEST'] = 'x';
    try {
      await applier().apply(cmd(4, { catchup: true }));
    } finally {
      delete process.env['MACHINE_SECRET_TEST'];
    }
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
      MACHINE_LOG_INDEX: '4',
      MACHINE_LOG_PROPOSAL_ID: 'p4',
      MACHINE_LOG_AT: '1004',
      MACHINE_LOG_ORIGIN: 'uuid-a',
      MACHINE_LOG_PROPOSER: 'uuid-p',
      MACHINE_LOG_SELF: 'uuid-b',
      MACHINE_LOG_CATCHUP: '1',
    });
  });
  it('refuses a command larger than maxInputBytes without running the tool', async () => {
    write('ok', {}, { maxInputBytes: 100 });
    await expect(applier().apply(cmd(1, { args: { big: 'y'.repeat(500) } }))).rejects.toThrow(/maxInputBytes/);
    expect(seen()).toEqual([]);
  });
  it('a command of another topic is ignored', async () => {
    write('ok');
    await applier().apply(cmd(1, { topic: 'other' }));
    expect(seen()).toEqual([]);
  });
});
