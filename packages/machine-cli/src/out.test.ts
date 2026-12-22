import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import { openCliLog, redact, DAILY_LOG_CAP_BYTES } from './cliLog.js';
import { createOut } from './out.js';

// The central output API: one place for what a command says (stdout), warns and fails (stderr) and keeps for diagnosis (the daily log).

function fake(opts: { verbose?: boolean; json?: boolean; logPath?: string | undefined } = {}) {
  const o = { stdout: '', stderr: '', details: [] as string[] };
  const out = createOut({
    stdout: (t) => (o.stdout += t),
    stderr: (t) => (o.stderr += t),
    detail: (t) => o.details.push(t),
    logPath: 'logPath' in opts ? opts.logPath : '/cfg/logs/2026-12-21.ndjson',
    verbose: opts.verbose ?? false,
    json: opts.json ?? false,
  });
  return { out, o };
}

describe('out API', () => {
  it('say prints one line on stdout', () => {
    const { out, o } = fake();
    out.say('hello');
    expect(o.stdout).toBe('hello\n');
    expect(o.stderr).toBe('');
  });

  it('result prints the text, or the JSON document with --json', () => {
    const a = fake();
    a.out.result({ a: 1 }, 'done\n');
    expect(a.o.stdout).toBe('done\n');
    const b = fake({ json: true });
    b.out.result({ a: 1 }, 'done\n');
    expect(JSON.parse(b.o.stdout)).toEqual({ a: 1 });
  });

  it('next prints the Next block (nextBlock format)', () => {
    const { out, o } = fake();
    out.next([['machine ping', 'check'], 'plain']);
    expect(o.stdout).toBe('\n  Next:\n    machine ping   check\n    plain\n');
  });

  it('warn prints [warn] cause and the fix on stderr', () => {
    const { out, o } = fake();
    out.warn('cannot do x', 'run y');
    expect(o.stderr).toBe('[warn] cannot do x\nFix: run y\n');
    const b = fake();
    b.out.warn('only cause');
    expect(b.o.stderr).toBe('[warn] only cause\n');
    expect(b.o.stdout).toBe('');
  });

  it('progress tells the person a wait started: one [info] line on stderr (stdout stays the result), not a detail', () => {
    const { out, o } = fake();
    out.progress('waiting up to 90 s');
    expect(o.stderr).toBe('[info] waiting up to 90 s\n');
    expect(o.stdout).toBe('');
    expect(o.details).toEqual([]);
  });

  it('detail goes to the log only, and is mirrored on stderr with --verbose', () => {
    const quiet = fake();
    quiet.out.detail('inner state');
    expect(quiet.o.details).toEqual(['inner state']);
    expect(quiet.o.stderr).toBe('');
    const loud = fake({ verbose: true });
    loud.out.detail('inner state');
    expect(loud.o.details).toEqual(['inner state']);
    expect(loud.o.stderr).toBe('[detail] inner state\n');
    expect(loud.o.stdout).toBe('');
  });

  it('fail prints cause, fix and the log path, and returns the exit code', () => {
    const { out, o } = fake();
    expect(out.fail('it broke', 'do z', 3)).toBe(3);
    expect(o.stderr).toBe('[fail] it broke\nFix: do z\nDetails: /cfg/logs/2026-12-21.ndjson\n');
    expect(o.stdout).toBe('');
  });

  it('fail without a log (help, version) omits the Details line', () => {
    const { out, o } = fake({ logPath: undefined });
    out.fail('it broke', 'do z', 1);
    expect(o.stderr).toBe('[fail] it broke\nFix: do z\n');
  });
});

describe('redact: secrets never reach the log', () => {
  it('masks a 4-digit PIN after PIN / pin', () => {
    expect(redact('PIN 1234 entered')).toBe('PIN <pin> entered');
    expect(redact('pin: 9876')).toBe('pin: <pin>');
    expect(redact('the PIN is 0042.')).toBe('the PIN is <pin>.');
  });
  it('keeps 4-digit numbers that are not a PIN', () => {
    expect(redact('port 4242 up')).toBe('port 4242 up');
  });
  it('masks passphrase-looking fields', () => {
    expect(redact('passphrase: hunter2 ok')).toBe('passphrase: <redacted> ok');
    expect(redact('Password=abc def')).toBe('Password=<redacted> def');
    expect(redact('--passphrase s3cret next')).toBe('--passphrase <redacted> next');
    expect(redact('{"passphrase":"a b"}')).not.toContain('a b');
    expect(redact('token: abc123')).toBe('token: <redacted>');
  });
});

describe('the daily log', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'machine-out-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const NOW = Date.parse('2026-12-21T10:00:00Z');

  it('exposes detail() and the path of today log; detail is redacted and control chars stripped', () => {
    const log = openCliLog(dir, ['status'], () => undefined, () => NOW);
    expect(log.path).toBe(join(dir, 'logs', '2026-12-21.ndjson'));
    log.detail('PIN 1234\nforged');
    const lines = readFileSync(log.path, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { msg: string }).msg);
    expect(lines.at(-1)).toBe('PIN <pin> forged');
  });

  it('stops growing at the cap and leaves one visible marker per command', () => {
    mkdirSync(join(dir, 'logs'), { recursive: true });
    const file = join(dir, 'logs', '2026-12-21.ndjson');
    writeFileSync(file, 'x'.repeat(DAILY_LOG_CAP_BYTES));
    const log = openCliLog(dir, ['status'], () => undefined, () => NOW);
    log.detail('one');
    log.detail('two');
    const text = readFileSync(file, 'utf8');
    expect(text.length).toBeLessThan(DAILY_LOG_CAP_BYTES + 1000);
    expect(text).not.toContain('"one"');
    expect(text.match(/log size cap/g)?.length).toBe(1);
    expect(text).toContain('machine cli logs');
    expect(existsSync(file)).toBe(true);
  });
});

describe('--verbose on every command (real CLI entry)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'machine-verbose-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is accepted by a non-join command (no usage refusal)', async () => {
    let err = '';
    await runCli(['--config-dir', dir, 'allowed', '--verbose'], { stdout: () => undefined, stderr: (t) => (err += t) });
    expect(err).not.toMatch(/--verbose only applies/);
  });
});
