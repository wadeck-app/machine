import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unknownSubcommandProblem } from './cliHelp.js';
import { cliRaw } from './testing.js';
import { arityProblem } from './usageFail.js';

// B6b: the usage errors of the admin / peer / policy / run / requests / startup commands are `[fail] <cause>.`, `Fix: <the exact command to type>` and the
// Details line: three lines at most, never a pasted usage block. Pure: the checks run before any daemon, port, relay, key or terminal is reached.

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-usagesub-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Runs the command line, expects `code` and nothing on stdout, and returns the lines of stderr. */
async function refused(args: string[], code = 2): Promise<string[]> {
  const r = await cliRaw(root, args);
  expect(r.code, r.err).toBe(code);
  expect(r.out).toBe('');
  const lines = r.err.split('\n');
  expect(lines.pop(), 'stderr ends with a newline').toBe('');
  return lines;
}

function expectUsage(lines: string[], cause: string, fix: string): void {
  expect(lines[0]).toBe(`[fail] ${cause}`);
  expect(lines[1]).toBe(`Fix: ${fix}`);
  expect(lines.length, lines.join('\n')).toBeLessThanOrEqual(3);
  if (lines.length === 3) {
    expect(lines[2]).toMatch(/^Details: .+/);
  }
  // No usage block: the old format is gone.
  expect(lines.join('\n')).not.toMatch(/usage:/);
}

describe('the pure builders', () => {
  it('arityProblem names the missing argument, or the first extra one', () => {
    expect(arityProblem('admin pin', '<admin.json>', 'the admin.json file', undefined)).toEqual({ cause: '`machine admin pin` needs the admin.json file.', fix: 'machine admin pin <admin.json>' });
    expect(arityProblem('admin pin', '<admin.json>', undefined, 'b')).toEqual({ cause: 'unexpected argument "b" for `machine admin pin`.', fix: 'machine admin pin <admin.json>' });
  });

  it('unknownSubcommandProblem: cause and fix on screen, the one-line list in the log', () => {
    expect(unknownSubcommandProblem('peer', 'frob')).toEqual({
      cause: 'unknown peer subcommand "frob".',
      fix: 'machine peer --help',
      detail: 'unknown peer subcommand "frob": machine peer info | import | connect | forget-record; see `machine peer --help`',
    });
    expect(unknownSubcommandProblem('admin', undefined).cause).toBe('`machine admin` needs a subcommand.');
    expect(unknownSubcommandProblem('admin', 'distribute')).toMatchObject({ cause: 'unknown admin subcommand "distribute": it was renamed.', fix: 'machine admin resend <machine|uuid>' });
    expect(unknownSubcommandProblem('peer', 'wake')).toMatchObject({ cause: 'unknown peer subcommand "wake": it was renamed.', fix: 'machine wake <machine>' });
  });
});

// [command line, cause, fix]
const CASES: Array<[string[], string, string]> = [
  // Unknown or missing subcommands.
  [['admin', 'frob'], 'unknown admin subcommand "frob".', 'machine admin --help'],
  [['peer', 'frob'], 'unknown peer subcommand "frob".', 'machine peer --help'],
  [['admin', 'distribute', 'laptop'], 'unknown admin subcommand "distribute": it was renamed.', 'machine admin resend <machine|uuid>'],
  [['admin', 'resend'], '`machine admin resend` needs a machine or --policy.', 'machine admin resend <machine|uuid>'],
  [['peer', 'wake'], 'unknown peer subcommand "wake": it was renamed.', 'machine wake <machine>'],
  [['policy', 'frob'], 'unknown policy subcommand "frob".', 'machine policy --help'],
  [['policy', 'local', 'frob'], 'unknown policy local subcommand "frob".', 'machine policy local enable'],
  [['startup', 'frob'], 'unknown startup argument "frob".', 'machine startup --help'],
  [['startup', 'enable', 'now'], 'unknown startup argument "enable now".', 'machine startup --help'],
  // admin allow / block.
  [['admin', 'allow'], '`machine admin allow` needs a machine.', 'machine admin allow <machine> -- <command>'],
  [['admin', 'allow', 'laptop'], '`machine admin allow` needs a command.', 'machine admin allow laptop -- <command>'],
  [['admin', 'allow', 'laptop', '--list', '--remove'], '--list and --remove cannot be combined.', 'machine admin allow laptop --list'],
  [['admin', 'allow', 'laptop', '--list', '--', 'echo'], '--list takes no command.', 'machine admin allow laptop --list'],
  [['admin', 'allow', 'laptop', '--remove', '--index', '2', '--', 'echo'], '--index replaces the command: give one or the other.', 'machine admin allow laptop --remove --index 2'],
  [['admin', 'block'], '`machine admin block` needs a machine.', 'machine admin block <machine> -- <command>'],
  [['admin', 'block', 'laptop'], '`machine admin block` needs a command.', 'machine admin block laptop -- <command>'],
  [['admin', 'block', 'laptop', '--remove', '--index', '2', '--', 'echo'], '--index replaces the command: give one or the other.', 'machine admin block laptop --remove --index 2'],
  // The other admin subcommands.
  [['admin', 'pin'], '`machine admin pin` needs the admin.json file.', 'machine admin pin <admin.json>'],
  [['admin', 'pin', 'a', 'b'], 'unexpected argument "b" for `machine admin pin`.', 'machine admin pin <admin.json>'],
  [['admin', 'sign-policy'], '`machine admin sign-policy` needs the draft.json file.', 'machine admin sign-policy <draft.json>'],
  [['admin', 'resend'], '`machine admin resend` needs a machine or --policy.', 'machine admin resend <machine|uuid>'],
  [['admin', 'resend', 'a', '--policy', 'p.json'], '`machine admin resend` takes a machine or --policy, not both.', 'machine admin resend --policy p.json'],
  [['admin', 'resend', 'a', 'b'], 'unexpected argument "b" for `machine admin resend`.', 'machine admin resend <machine|uuid>'],
  [['admin', 'notify-to'], '`machine admin notify-to` needs a machine or --list.', 'machine admin notify-to <machine>'],
  [['admin', 'notify-to', '--list', 'laptop'], '--list takes no machine.', 'machine admin notify-to --list'],
  [['admin', 'forget-relay-record'], '`machine admin forget-relay-record` needs a machine or uuid.', 'machine admin forget-relay-record <machine|uuid>'],
  [['admin', 'register'], '`machine admin register` needs the info.json file.', 'machine admin register <info.json> --out <bundle.json>'],
  [['admin', 'login', 'a', 'b'], 'unexpected argument "b" for `machine admin login`.', 'machine admin login'],
  [['admin', 'approve', 'a', 'b'], 'unexpected argument "b" for `machine admin approve`.', 'machine admin approve'],
  [['admin', 'revoke'], '`machine admin revoke` needs a machine, alias or uuid.', 'machine admin revoke <name|alias|uuid>'],
  [['admin', 'rename', 'laptop'], '`machine admin rename` needs a machine and its new name.', 'machine admin rename laptop <new-name>'],
  [['admin', 'rename', 'a', 'b', 'c'], 'unexpected argument "c" for `machine admin rename`.', 'machine admin rename <machine> <new-name>'],
  [['admin', 'alias'], '`machine admin alias` needs an action: set, rm, list or send.', 'machine admin alias list'],
  [['admin', 'alias', 'set', 'box'], 'wrong arguments for `machine admin alias set`.', 'machine admin alias set <alias> <machine>'],
  [['admin', 'alias', 'rm'], 'wrong arguments for `machine admin alias rm`.', 'machine admin alias rm <alias>'],
  [['admin', 'alias', 'list', 'x'], 'wrong arguments for `machine admin alias list`.', 'machine admin alias list'],
  [['admin', 'alias', 'frob'], 'unknown alias action "frob".', 'machine admin alias list'],
  // peer and policy install.
  [['peer', 'import'], '`machine peer import` needs the bundle.json file.', 'machine peer import <bundle.json>'],
  [['peer', 'forget-record'], '`machine peer forget-record` needs a peer.', 'machine peer forget-record <peer>'],
  [['peer', 'forget-record', 'a', 'b'], 'unexpected argument "b" for `machine peer forget-record`.', 'machine peer forget-record <peer>'],
  [['policy', 'install'], '`machine policy install` needs the signed-policy.json file.', 'machine policy install <signed-policy.json>'],
  // policy local / delegate / block / allow.
  [['policy', 'local', 'enable', 'x'], 'unexpected argument "x" for `machine policy local enable`.', 'machine policy local enable'],
  [['policy', 'delegate', 'x'], 'unexpected argument "x" for `machine policy delegate`.', 'machine policy delegate'],
  [['policy', 'block'], '`machine policy block` needs a command.', 'machine policy block -- <command>'],
  [['policy', 'block', '--remove', '--index', '2', '--', 'echo'], '--index replaces the command: give one or the other.', 'machine policy block --remove --index 2'],
  [['policy', 'allow', '--list', '--remove'], '--list and --remove cannot be combined.', 'machine policy allow --list'],
  [['policy', 'allow', '--list', '--', 'echo'], '--list takes no command and no --peer.', 'machine policy allow --list'],
  [['policy', 'allow', '--remove', '--index', '2', '--', 'echo'], '--index replaces the command: give one or the other.', 'machine policy allow --remove --index 2'],
  // requests.
  [['requests', '--limit', '0'], '--limit must be a whole number from 1 to 1000, got "0".', 'machine help requests'],
  [['requests', '--history', '--since', 'soon'], '--since "soon" is not understood: use a duration (30m, 2h, 3d) or a local date (2026-11-20 or "2026-11-20 21:30").', 'machine help requests'],
];

describe('usage errors of the network, policy, requests and startup commands', () => {
  it.each(CASES)('%j', async (args, cause, fix) => {
    expectUsage(await refused(args), cause, fix);
  });

  // `machine run` keeps its exit 255; with --json the document carries the same sentence.
  it('machine run without a command: [fail] + Fix, exit 255, no usage block', async () => {
    expectUsage(await refused(['run', 'laptop'], 255), '`machine run` needs a command after "--".', 'machine run laptop -- <command>');
    expectUsage(await refused(['run'], 255), '`machine run` needs a machine and a command.', 'machine run <machine> -- <command>');
    expectUsage(await refused(['run', 'a', 'b', '--', 'echo'], 255), 'unexpected argument "b" for `machine run`: the command goes after "--".', 'machine run a -- <command>');
  });

  it('machine run --json: one document, same sentence as "<cause> Fix: <fix>"', async () => {
    const r = await cliRaw(root, ['run', 'laptop', '--json']);
    expect(r.code).toBe(255);
    const doc = JSON.parse(r.out);
    expect(doc.code).toBe('usage');
    expect(doc.message).toBe('`machine run` needs a command after "--". Fix: machine run laptop -- <command>');
  });
});
