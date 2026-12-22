import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliRaw } from './testing.js';
import { cmdAliasWords } from './cmdAliasFlags.js';
import { parseIndex } from './cliTypes.js';

// B6c: the usage errors of the commands that still printed `usage: ...` (log, admin key / share-key / allow-set / invite / cmd-alias, wake, wake-info, allowed, ping,
// requests <machine>, peer connect, policy cmd-alias), the --index error and the "words with spaces or quotes" error are `[fail] <cause>.`, `Fix: <the exact command>` and the
// Details line. Pure: the checks run before any daemon, port, relay, key or terminal is reached; exit codes are the ones the commands had.

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-usagecmd-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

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
  if (lines.length === 3) expect(lines[2]).toMatch(/^Details: .+/);
  expect(lines.join('\n')).not.toMatch(/usage:/);
}

const QUOTE = 'the command has words with spaces or quotes: pass it as ONE quoted argument.';
const SET_FIX = 'machine admin allow-set laptop abcdef12';

// [command line, cause, fix]
const CASES: Array<[string[], string, string]> = [
  // machine log
  [['log', 'x'], 'unexpected argument "x" for `machine log`.', 'machine help log'],
  [['log', '--sent', '--received'], '--sent and --received contradict each other.', 'machine log --sent'],
  [['log', '--follow', 'x'], 'unexpected argument "x" for `machine log`.', 'machine help log'],
  [['log', '--follow', '--sent', '--received'], '--sent and --received contradict each other.', 'machine log --follow --sent'],
  [['log', '--follow', '--machine', 'a'], '--machine does not combine with --follow.', 'machine log --follow'],
  [['log', '--follow', '--limit', '5'], '--limit needs --since with --follow.', 'machine log --follow --since 30m --limit 5'],
  [['log', '--follow', '--width', '10'], '--width needs a number of columns from 40 to 300, got "10".', 'machine log --follow --width 120'],
  // machine admin key / share-key
  [['admin', 'key', 'accept'], '`machine admin key accept` needs the id of a copy.', 'machine admin key accept <id>'],
  [['admin', 'key', 'reject'], '`machine admin key reject` needs the id of a copy.', 'machine admin key reject <id>'],
  [['admin', 'key', 'frob'], 'unknown action "frob" for `machine admin key`.', 'machine admin key list'],
  [['admin', 'key', 'reencrypt', 'x'], 'unexpected argument "x" for `machine admin key reencrypt`.', 'machine admin key reencrypt'],
  [['admin', 'key', 'accept', 'a', 'b'], 'unexpected argument "b" for `machine admin key accept`.', 'machine admin key accept <id>'],
  [['admin', 'share-key'], '`machine admin share-key` needs --to.', 'machine admin share-key --to <machine>[,<machine>...]'],
  [['admin', 'share-key', 'x', '--to', 'a'], 'unexpected argument "x" for `machine admin share-key`.', 'machine admin share-key --to a'],
  // machine admin allow-set
  [['admin', 'allow-set'], '`machine admin allow-set` needs a machine and a set id.', 'machine admin allow-set <machine> <set-id> --entries <numbers or ids>'],
  [['admin', 'allow-set', 'laptop'], '`machine admin allow-set` needs a machine and a set id.', 'machine admin allow-set laptop <set-id> --entries <numbers or ids>'],
  [['admin', 'allow-set', 'laptop', 'abcdef12', 'x'], 'unexpected argument "x" for `machine admin allow-set`.', `${SET_FIX} --entries <numbers or ids>`],
  [['admin', 'allow-set', 'laptop', 'zz'], '"zz" is not a set id.', 'machine requests laptop'],
  [['admin', 'allow-set', 'laptop', 'abcdef12'], 'choose what to do with the set: --entries, --all-entries, --aliases or --deny.', `${SET_FIX} --entries <numbers or ids>`],
  [['admin', 'allow-set', 'laptop', 'abcdef12', '--deny', '--aliases', 'x'], '--deny signs nothing, so it takes no --aliases.', `${SET_FIX} --deny`],
  [['admin', 'allow-set', 'laptop', 'abcdef12', '--deny', '--times', '2'], '--deny signs nothing, so it takes no lifetime and no --out.', `${SET_FIX} --deny`],
  [['admin', 'allow-set', 'laptop', 'abcdef12', '--all-entries', '--reason', 'no'], '--reason belongs to --deny.', `${SET_FIX} --deny --reason "<text>"`],
  // machine admin invite, wake, wake-info, allowed, ping, requests <machine>
  [['admin', 'invite', 'a'], 'unexpected argument "a" for `machine admin invite`.', 'machine admin invite'],
  [['wake'], '`machine wake` needs a machine.', 'machine wake <machine>'],
  [['wake', 'a', 'b'], 'unexpected argument "b" for `machine wake`.', 'machine help wake'],
  [['wake-info'], '`machine wake-info` needs a machine.', 'machine wake-info <machine>'],
  [['wake-info', 'a', 'b'], 'unexpected argument "b" for `machine wake-info`.', 'machine help wake-info'],
  [['allowed'], '`machine allowed` needs a machine.', 'machine allowed <machine>'],
  [['allowed', 'a', 'b'], 'unexpected argument "b" for `machine allowed`.', 'machine help allowed'],
  [['ping', 'a', 'b'], 'unexpected argument "b" for `machine ping`.', 'machine help ping'],
  [['requests', 'a', 'b'], 'unexpected argument "b" for `machine requests`.', 'machine help requests'],
  [['requests', 'a', '--all'], 'a machine and --all cannot be combined.', 'machine requests --all'],
  // machine peer connect
  [['peer', 'connect'], '`machine peer connect` needs a machine.', 'machine peer connect <machine> --show'],
  [['peer', 'connect', 'a', 'b'], 'unexpected argument "b" for `machine peer connect`.', 'machine peer connect a --show'],
  [['peer', 'connect', 'a'], 'nothing to set.', 'machine peer connect a --address <host:port>'],
  // machine admin cmd-alias / machine policy cmd-alias
  [['admin', 'cmd-alias'], '`machine admin cmd-alias` needs an operation: set, rm or list.', 'machine admin cmd-alias list <machine>'],
  [['admin', 'cmd-alias', 'frob'], 'unknown cmd-alias operation "frob".', 'machine admin cmd-alias list <machine>'],
  [['admin', 'cmd-alias', 'list'], '`machine admin cmd-alias list` needs a machine.', 'machine admin cmd-alias list <machine>'],
  [['admin', 'cmd-alias', 'list', 'laptop', 'x'], '`machine admin cmd-alias list` takes no name or text.', 'machine admin cmd-alias list laptop'],
  [['admin', 'cmd-alias', 'rm', 'laptop'], '`machine admin cmd-alias rm` needs a name.', 'machine admin cmd-alias rm laptop <name>'],
  [['admin', 'cmd-alias', 'rm', 'laptop', 'say', 'x'], '`machine admin cmd-alias rm` takes only the name.', 'machine admin cmd-alias rm laptop say'],
  [['admin', 'cmd-alias', 'set', 'laptop'], '`machine admin cmd-alias set` needs a name.', 'machine admin cmd-alias set laptop <name> "<text>"'],
  [['admin', 'cmd-alias', 'set', 'laptop', 'say'], '`machine admin cmd-alias set` needs the text of <@say>.', 'machine admin cmd-alias set laptop say "<text>"'],
  [['admin', 'cmd-alias', 'set', 'laptop', 'say', 'echo', 'hello'], 'the text of <@say> must be ONE quoted argument (got 2 words).', 'machine admin cmd-alias set laptop say "echo hello"'],
  [['policy', 'cmd-alias'], '`machine policy cmd-alias` needs an operation: set, rm or list.', 'machine policy cmd-alias list'],
  [['policy', 'cmd-alias', 'list', 'x'], '`machine policy cmd-alias list` takes no name or text.', 'machine policy cmd-alias list'],
  [['policy', 'cmd-alias', 'set', 'say'], '`machine policy cmd-alias set` needs the text of <@say>.', 'machine policy cmd-alias set say "<text>"'],
  [['policy', 'cmd-alias', 'set', 'say', 'echo', 'hi'], 'the text of <@say> must be ONE quoted argument (got 2 words).', 'machine policy cmd-alias set say "echo hi"'],
  // --index and words with spaces or quotes
  [['admin', 'allow', 'laptop', '--remove', '--index', 'x'], '--index must be the number shown before an entry, from 1 to 200, got "x".', 'machine allowed laptop'],
  [['admin', 'block', 'laptop', '--remove', '--index', '0'], '--index must be the number shown before an entry, from 1 to 200, got "0".', 'machine allowed laptop'],
  [['policy', 'allow', '--remove', '--index', 'x'], '--index must be the number shown before an entry, from 1 to 200, got "x".', 'machine policy allow --list'],
  [['policy', 'block', '--remove', '--index', 'x'], '--index must be the number shown before an entry, from 1 to 200, got "x".', 'machine policy allow --list'],
  [['admin', 'allow', 'laptop', '--', 'echo', 'a b'], QUOTE, 'machine admin allow laptop -- "<the whole command>"'],
  [['admin', 'block', 'laptop', '--', 'echo', 'a b'], QUOTE, 'machine admin block laptop -- "<the whole command>"'],
  [['policy', 'allow', '--', 'echo', 'a b'], QUOTE, 'machine policy allow -- "<the whole command>"'],
  [['policy', 'block', '--', 'echo', 'a b'], QUOTE, 'machine policy block -- "<the whole command>"'],
];

describe('the commands that printed `usage: ...` and the two cause-only errors', () => {
  it.each(CASES)('%j', async (args, cause, fix) => {
    expectUsage(await refused(args), cause, fix);
  });

  it('machine run with words that need quoting: exit 255, the --json document carries "<cause> Fix: <fix>"', async () => {
    expectUsage(await refused(['run', 'laptop', '--', 'echo', 'a b'], 255), QUOTE, 'machine run laptop -- "<the whole command>"');
    const r = await cliRaw(root, ['run', 'laptop', '--json', '--', 'echo', 'a b']);
    expect(r.code).toBe(255);
    const doc = JSON.parse(r.out);
    expect(doc.code).toBe('usage');
    expect(doc.message).toBe(`${QUOTE} Fix: machine run laptop -- "<the whole command>"`);
  });

  it('the long text goes to the log, shown with --verbose and not otherwise', async () => {
    const quiet = await cliRaw(root, ['allowed']);
    expect(quiet.err).not.toContain('read-only');
    const loud = await cliRaw(root, ['allowed', '--verbose']);
    expect(loud.err).toContain('[detail] usage: machine allowed <machine>   (name, alias, uuid or unique uuid prefix; read-only)');
  });
});

describe('the pure parts', () => {
  it('parseIndex: the cause has no trailing dot (the caller adds it)', () => {
    expect(parseIndex('x')).toEqual({ ok: false, message: '--index must be the number shown before an entry, from 1 to 200, got "x"' });
  });

  it('cmdAliasWords returns the usage problem', () => {
    expect(cmdAliasWords(['set', 'say'], [], 'machine policy')).toMatchObject({ ok: false, problem: { cause: '`machine policy cmd-alias set` needs the text of <@say>.', fix: 'machine policy cmd-alias set say "<text>"' } });
    expect(cmdAliasWords(['list'], [], 'machine policy')).toEqual({ ok: true, mode: 'list' });
  });
});
