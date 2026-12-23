import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import type { CliMetaDeps } from './cliMeta.js';

// Decision 66: every command group answers `--help`, `help`, `machine help <group>` and `<group> <sub> --help` with its own help
// (no configuration directory needed), refuses an unknown subcommand with the list, and shows a read-only view when invoked bare.

const GROUPS: Record<string, string[]> = {
  admin: ['init', 'login', 'approve', 'revoke', 'rename', 'alias', 'allow', 'distribute', 'forget-relay-record', 'pin', 'register', 'sign-policy'],
  peer: ['info', 'import', 'connect', 'forget-record'],
  startup: ['status', 'enable', 'disable'],
  cli: ['version', 'update', 'rollback', 'self-check', 'logs', 'post-update', 'register'],
  policy: ['install', 'allow', 'local', 'delegate'],
};

let root: string;
let missing: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-help-'));
  // Never created: help must not need it, nor create it, nor log into it.
  missing = join(root, 'not-created');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function run(args: string[], dir = missing, cliMeta: Partial<CliMetaDeps> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await runCli([...args, '--config-dir', dir], { stdout: (t) => (out += t), stderr: (t) => (err += t), cliMeta });
  return { code, out, err };
}

describe('group help: the four forms', () => {
  it.each(Object.entries(GROUPS))('%s: --help, help and `machine help %s` print the same group help on stdout, exit 0, nothing else', async (group, subs) => {
    const forms = [[group, '--help'], [group, 'help'], ['help', group], [group, '-h']];
    const answers = [];
    for (const args of forms) {
      const r = await run(args);
      expect(r.code, args.join(' ')).toBe(0);
      expect(r.err, args.join(' ')).toBe('');
      answers.push(r.out);
    }
    expect(new Set(answers).size).toBe(1);
    const text = answers[0] as string;
    expect(text).toMatch(new RegExp(`^machine ${group} - `));
    for (const sub of subs) expect(text, sub).toMatch(new RegExp(`^  ${sub}\\b`, 'm'));
    expect(text).toContain('Examples:');
    expect(text).toContain(`machine ${group} <subcommand> --help`);
    // Contextual: not the global list.
    expect(text).not.toContain('Getting started');
    // Needs no configuration directory: nothing was created (no folder, no log).
    expect(existsSync(missing)).toBe(false);
  });

  it.each(Object.entries(GROUPS).flatMap(([group, subs]) => subs.map((sub) => [group, sub] as const)))('machine %s %s --help prints that subcommand only, with an example, exit 0', async (group, sub) => {
    for (const args of [[group, sub, '--help'], [group, 'help', sub], ['help', group, sub]]) {
      const r = await run(args);
      expect(r.code, args.join(' ')).toBe(0);
      expect(r.err, args.join(' ')).toBe('');
      expect(r.out).toMatch(new RegExp(`^machine ${group} ${sub}\\b`));
      expect(r.out).toContain('Examples:');
      expect(r.out).toContain(`machine ${group} --help`);
    }
    expect(existsSync(missing)).toBe(false);
  });

  it('an unknown subcommand with --help is still a usage error', async () => {
    const r = await run(['admin', 'frobnicate', '--help']);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/unknown admin subcommand "frobnicate"/);
  });

  it('machine help alone is the global help; an unknown topic is a usage error naming the groups', async () => {
    const all = await run(['help']);
    expect(all.code).toBe(0);
    expect(all.out).toBe((await run(['--help'])).out);
    const bad = await run(['help', 'frobnicate']);
    expect(bad.code).toBe(2);
    expect(bad.out).toBe('');
    expect(bad.err).toMatch(/^\[fail\] unknown help topic "frobnicate"\.\nFix: machine --help\n/);
  });

  it('a non-group command prints its own text for --help and for `machine help <command>`', async () => {
    const r = await run(['ping', '--help']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('ping [<machine>] [--count <n>]');
    expect(r.out).not.toContain('Getting started');
    expect((await run(['help', 'ping'])).out).toBe(r.out);
  });

  it('`machine help network` (and --help) explain the named networks, and peer connect documents --network', async () => {
    const r = await run(['help', 'network']);
    expect(r.code).toBe(0);
    for (const needle of ['network use <name>', 'list [--json]', 'copy <from> <to>', 'connections-<name>.json', 'active-network.json', '1 to 24', 'never a merge', 'vissigen', 'home', '[warn]']) expect(r.out).toContain(needle);
    expect((await run(['network', '--help'])).out).toBe(r.out);
    const connect = await run(['peer', 'connect', '--help']);
    expect(connect.code).toBe(0);
    expect(connect.out).toContain('--network <name>');
  });

  it('the global help says what a bare group does and where the group help is', async () => {
    const r = await run(['--help']);
    expect(r.out).toMatch(/machine help <group>/);
    expect(r.out).toMatch(/machine <group> <subcommand> --help/);
    // What a bare group does is in the long text of the start topic.
    expect((await run(['help', 'start'])).out).toMatch(/machine <group>.*current state/s);
  });
});

describe('unknown subcommand: [fail] names it, Fix points to the group help (the one-line list is in the log)', () => {
  it.each(Object.entries(GROUPS))('%s', async (group) => {
    // A configuration directory that exists, as in real use.
    const r = await run([group, 'frobnicate'], root);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    const lines = r.err.trim().split('\n');
    expect(lines[0]).toBe(group === 'startup' ? '[fail] unknown startup argument "frobnicate".' : `[fail] unknown ${group} subcommand "frobnicate".`);
    expect(lines[1]).toBe(`Fix: machine ${group} --help`);
    // Cause, fix and the log line at most: no list of the subcommands on the screen.
    expect(lines.length).toBeLessThanOrEqual(3);
  });
});

describe('a bare group shows its read-only view (or its help), exit 0', () => {
  it('alias: the group is gone, every form says where aliases are now (exit 2), and no help lists it', async () => {
    expect((await run(['init', '--name', 'desktop'], root)).code).toBe(0);
    for (const argv of [['alias'], ['alias', '--json'], ['alias', 'set', 'home', 'desktop'], ['alias', 'help'], ['help', 'alias']]) {
      const r = await run(argv, root);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.err, argv.join(' ')).toMatch(/machine admin alias set <alias> <machine>/);
    }
    const top = await run(['--help'], root);
    expect(top.out).not.toMatch(/\balias list \| set/);
    expect(top.out).not.toMatch(/local alias/i);
    expect(top.out).not.toMatch(/command groups \(admin, peer, startup, cli, alias/);
  });

  it('peer: the peers this machine knows, like machine list, then where the peer commands are', async () => {
    await run(['init', '--name', 'desktop'], root);
    const list = await run(['list'], root);
    const bare = await run(['peer'], root);
    expect(bare.code, bare.err).toBe(0);
    expect(bare.out.startsWith(list.out)).toBe(true);
    expect(bare.out).toContain('machine peer --help');
    expect((await run(['peer', '--json'], root)).out).toBe((await run(['list', '--json'], root)).out);
  });

  it('peer before init: the same actionable failure as machine list', async () => {
    const list = await run(['list'], root);
    const bare = await run(['peer'], root);
    expect(bare.code).toBe(1);
    expect(bare.err).toBe(list.err);
  });

  it('cli: the version view of `machine cli version`, no update is started', async () => {
    const seen: string[] = [];
    const r = await run(['cli'], root, { version: '2026.11.14-592-bbbbbbbb', showVersion: async (pkg, v) => void seen.push(`${pkg} ${v}`) });
    expect(r.code, r.err).toBe(0);
    expect(seen).toEqual(['@wadeck-app/machine-cli 2026.11.14-592-bbbbbbbb']);
    expect(r.out).toContain('machine cli --help');
  });

  it('policy: no read-only view exists, so the group help (stdout, exit 0)', async () => {
    const r = await run(['policy'], root);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(r.out).toMatch(/^machine policy - /);
  });

  it('a stray option on a bare group is still refused (never silently ignored)', async () => {
    const r = await run(['admin', '--reject'], root);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--reject/);
  });
});

describe('typed parameters in the help (typed-parameters.md)', () => {
  it.each([
    [['admin', 'allow', '--help'], ['--times <n>', '--for <duration>', '--until <date>', '--index <n>', '<n:int(1,500)>', 'hexid(8)', 'enum(a|b)', 'never starts with "-"', '365d']],
    [['policy', 'allow', '--help'], ['--times <n> | --for <duration> | --until <date>', '--index <n>', 'PERMANENT default entries']],
    [['help', 'admin-reference'], ['--times <n> | --for <duration> | --until <date>', 'TYPED template', 'a typed entry is version 2', 'machine cli']],
    [['help', 'allowed'], ['[typed]']],
  ])('%j documents the lifetime, the types and the numbered removal', async (args, wanted) => {
    const r = await run(args);
    expect(r.code, r.err).toBe(0);
    for (const text of wanted) expect(r.out, text).toContain(text);
  });
});

describe('machine admin revoke --help', () => {
  it('describes the current result lines, the exit code and where the causes are kept', async () => {
    const r = await run(['admin', 'revoke', '--help']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('"told now" (reached directly), "will be told when it is back" (the relay inbox holds it, the machine takes it at its next inbox check)');
    expect(r.out).toContain('"offline, not told yet" (not reachable and no relay inbox: run `machine admin distribute <uuid>` when it is back, safe to run again)');
    expect(r.out).toContain('"not told: failed (details below)" (the error lines below name the cause and the fix, exit 1)');
    expect(r.out).toContain('The cause of each machine is kept in the command log (`machine cli logs`); --verbose also shows it on stderr as [detail] lines');
    expect(r.out).not.toContain('within 60 s of coming online');
  });
});

describe('admin notify-to help (MACH-172)', () => {
  it.each([['help', 'admin', 'notify-to'], ['admin', 'notify-to', '--help'], ['admin', 'help', 'notify-to']])('%s %s %s prints the usage, the effect, why it matters and real examples', async (...args) => {
    const r = await run(args);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(r.out).toContain('machine admin notify-to <machine>... | --list');
    expect(r.out).toContain('REPLACES');
    expect(r.out).toContain('Needs admin key');
    expect(r.out).toContain('machine admin notify-to yoga6 midgard2');
    expect(r.out).toContain('machine admin notify-to --list');
  });

  it('the group help lists it', async () => {
    expect((await run(['admin', '--help'])).out).toContain('notify-to <machine>... | --list');
  });
});
