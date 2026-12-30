import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliRaw } from './testing.js';

// B6: a usage error is `[fail] <cause>.`, `Fix: <the exact command to type>` and the Details line: three lines, never a pasted usage block.
// Pure: nothing here reaches a daemon, a port, a relay or a terminal (the checks run before any of them).

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-usagetext-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Runs the command line, expects exit 2 and nothing on stdout, and returns the lines of stderr. */
async function usage(args: string[]): Promise<string[]> {
  const r = await cliRaw(root, args);
  expect(r.code, r.err).toBe(2);
  expect(r.out).toBe('');
  const lines = r.err.split('\n');
  expect(lines.pop(), 'stderr ends with a newline').toBe('');
  return lines;
}

/** The two exact lines, then (at most) the Details line pointing to the log. */
function expectUsage(lines: string[], cause: string, fix: string): void {
  expect(lines[0]).toBe(`[fail] ${cause}`);
  expect(lines[1]).toBe(`Fix: ${fix}`);
  expect(lines.length, lines.join('\n')).toBeLessThanOrEqual(3);
  if (lines.length === 3) {
    expect(lines[2]).toMatch(/^Details: .+/);
  }
}

// [command line, cause, fix]
const CASES: Array<[string[], string, string]> = [
  // The command line itself.
  [[], 'no command given.', 'machine --help'],
  [['frobnicate'], 'unknown command "frobnicate".', 'machine --help'],
  [['resolve'], '`machine resolve` needs a reference.', 'machine resolve <name|alias|uuid>'],
  [['list', 'extra'], 'unexpected argument "extra" for `machine list`.', 'machine help list'],
  [['ping', '--count'], '--count needs a value.', 'machine ping --count <value>'],
  [['--count'], '--count needs a value.', 'machine <command> --count <value>'],
  [['ping', '--bogus'], 'unknown option "--bogus".', 'machine help ping'],
  [['--bogus'], 'unknown option "--bogus".', 'machine --help'],
  [['frobnicate', '--bogus'], 'unknown option "--bogus".', 'machine --help'],
  // Flags on the wrong command: the cause names where the flag belongs, the fix is a command that works.
  [['list', '--via', 'h:1'], '--via only applies to `machine join`.', 'machine join --via <host:port>'],
  [['list', '--log'], '--log only applies to `machine join`.', 'machine join --log'],
  [['list', '--close'], '--close only applies to `machine admin invite`.', 'machine admin invite --close'],
  [['list', '--to', 'a'], '--to only applies to `machine admin share-key`.', 'machine admin share-key --to <machine>'],
  [['list', '--resend'], '--resend only applies to `machine admin share-key` and `machine admin policy ops`.', 'machine admin share-key --to <machine> --resend'],
  [['list', '--list'], '--list does not apply to `machine list`.', 'machine admin allow <machine> --list'],
  [['list', '--remove'], '--remove does not apply to `machine list`.', 'machine admin allow <machine> --remove -- <command>'],
  [['list', '--entries', '1'], '--entries only applies to `machine admin allow-set`.', 'machine admin allow-set <machine> <set-id> --entries 1'],
  [['list', '--all-entries'], '--all-entries only applies to `machine admin allow-set`.', 'machine admin allow-set <machine> <set-id> --all-entries'],
  [['list', '--times', '3'], '--times only applies to `machine admin allow`, `machine admin allow-set`, `machine policy allow` and `machine run`.', 'machine admin allow <machine> --times 3 -- <command>'],
  [['list', '--for', '2h'], '--for only applies to `machine admin allow`, `machine admin allow-set`, `machine policy allow` and `machine run`.', 'machine admin allow <machine> --for 2h -- <command>'],
  [['list', '--stdin', 'f.json'], '--stdin only applies to `machine run`, `machine admin allow` and `machine policy allow`.', 'machine run <machine> --stdin f.json -- <command>'],
  [['list', '--stdin-format', 'json'], '--stdin-format only applies to `machine run`.', 'machine run <machine> --stdin <file> --stdin-format json --stdin-chars letters -- <command>'],
  [['list', '--stdin-max', '8k'], '--stdin-max only applies with --stdin on `machine admin allow`, `machine policy allow` and `machine run`.', 'machine admin allow <machine> --stdin json --stdin-chars letters+digits+space -- <command>'],
  [['admin', 'allow', 'm', '--stdin', 'json', '--list'], '--stdin cannot be combined with --list or --remove.', 'machine admin allow <machine> --list'],
  [['list', '--replace-alias', 'flow'], '--replace-alias only applies to `machine admin allow-set-all`.', 'machine admin allow-set-all --manifest <file|-> --replace-alias flow --check'],
  [['list', '--message-right', 'flow-request:yoga6:mac-m2'], '--message-right only applies to `machine admin allow-set-all`.', 'machine admin allow-set-all --message-right flow-request:yoga6:mac-m2 --check'],
  [['list', '--drop-alias', 'flow'], '--drop-alias only applies to `machine admin allow-set-all`.', 'machine admin allow-set-all --manifest <file|-> --drop-alias flow --check'],
  [['list', '--manifest', 'm.json'], '--manifest only applies to `machine batch-allow`, `machine admin allow` and `machine admin allow-set-all`.', 'machine batch-allow <machine> --manifest m.json --check'],
  [['list', '--status'], '--status only applies to `machine batch-allow`.', 'machine batch-allow <machine> --manifest <file> --status'],
  [['list', '--withdraw', 'ab12cd34'], '--withdraw only applies to `machine batch-allow`.', 'machine batch-allow <machine> --withdraw ab12cd34'],
  [['list', '--ttl', '1h'], '--ttl only applies to `machine batch-allow`.', 'machine batch-allow <machine> --manifest <file> --ttl 1h'],
  [['list', '--why', 'x'], '--why only applies to `machine run` and `machine batch-allow`.', 'machine run <machine> --why "<reason>" -- <command>'],
  [['list', '--explain-pattern', 'task list'], '--explain-pattern only applies to `machine run`.', 'machine run --explain-pattern "task list"'],
  [['admin', 'allow', 'm', '--list', '--times', '3'], '--times cannot be combined with --list or --remove.', 'machine admin allow <machine> --times 3 -- <command>'],
  [['list', '--prune-expired'], '--prune-expired only applies to `machine admin allow`.', 'machine admin allow <machine> --prune-expired'],
  [['admin', 'allow', 'm', '--prune-expired', '--times', '3'], '--prune-expired cannot be combined with --times.', 'machine admin allow <machine> --prune-expired'],
  [['list', '--renew'], '--renew only applies to `machine admin allow` and `machine policy allow`.', 'machine admin allow <machine> --renew -- <command>'],
  [['admin', 'allow', 'm', '--renew', '--list'], '--renew cannot be combined with --list or --remove.', 'machine admin allow <machine> --renew -- <command>'],
  [['list', '--index', '2'], '--index only applies with --remove on `machine admin allow`, `machine policy allow` and the block commands.', 'machine admin allow <machine> --remove --index 2'],
  [['list', '--peer', 'p'], '--peer only applies to `machine policy allow` and `machine requests --history`.', 'machine policy allow --peer p -- <command>'],
  [['admin', 'share-key', '--all'], 'unknown option "--all" for `machine admin share-key`.', 'machine admin share-key --to <machine>,<machine>'],
  [['list', '--history'], '--history only applies to `machine requests`.', 'machine requests --history'],
  [['list', '--since', '3h'], '--since only applies to `machine requests`.', 'machine requests --history --since 3h'],
  [['list', '--sent'], '--sent only applies to `machine log`.', 'machine log --sent'],
  [['log', '--history'], '--history does not apply to `machine log`.', 'machine requests --history'],
  [['list', '--wait', '5m'], '--wait only applies to `machine run`, `machine run-defaults` and `machine batch-allow`.', 'machine run <machine> --wait 5m -- <command>'],
  [['list', '--on-refusal', 'fail'], '--on-refusal only applies to `machine run` and `machine run-defaults`.', 'machine run-defaults --on-refusal fail'],
  [['list', '--reset'], '--reset only applies to `machine run-defaults`, `machine hold-limits` and `machine carry`.', 'machine run-defaults --reset'],
  [['list', '--per-peer', '3'], '--per-peer only applies to `machine hold-limits`.', 'machine hold-limits --per-peer 3'],
  [['run-defaults', '--no-wait'], '--no-wait is a flag of one `machine run`.', 'machine run-defaults --on-refusal fail'],
  [['list', '--no-wait'], '--no-wait only applies to `machine run`, `machine join`, `machine admin approve` and `machine admin invite`.', 'machine run <machine> --no-wait -- <command>'],
  [['list', '--deny', '7'], '--deny only applies to `machine requests`.', 'machine requests --deny 7'],
  [['requests', '--deny', '7', '--all'], '--deny names one request: it cannot be combined with --all.', 'machine requests --deny 7'],
  [['list', '--reason', 'x'], '--reason only applies to `machine requests --deny`, `machine admin block` and `machine policy block`.', 'machine requests --deny <id> --reason "<text>"'],
  [['ping', 'm', '--wake', '--no-wake'], '--wake and --no-wake cannot be combined.', 'machine ping <machine> --wake'],
  [['list', '--wake'], '--wake only applies to `machine run`, `machine batch-allow`, `machine ping` and the `machine admin` commands that send a document to a machine (allow, block, revoke, share-key, ...).', 'machine ping <machine> --wake'],
  [['list', '--show'], '--show only applies to `machine peer connect`.', 'machine peer connect <machine> --show'],
  [['list', '--wake-mac', 'aa:bb:cc:dd:ee:ff'], '--wake-mac only applies to `machine peer connect`.', 'machine peer connect <machine> --wake-mac aa:bb:cc:dd:ee:ff'],
  [['list', '--address', 'a:1', '--address', 'b:2'], '--address can be given only once here.', 'machine peer connect <machine> --address a:1 --address b:2'],
  [['list', '--generate'], '--generate only applies to `machine admin init` and `machine setup`.', 'machine admin init --generate'],
  [['list', '--hint', 'x'], '--hint only applies to `machine admin init`, `machine setup` and `machine policy local enable`.', 'machine admin init --hint "<text>"'],
  [['admin', 'init', '--hint', '   '], '--hint: the hint is empty (only spaces): give a text that helps you remember the passphrase, or leave the hint out.', 'machine admin init --hint "<up to 80 printable ASCII characters>"'],
  [['list', '--policy', 'local'], '--policy only applies to `machine join`, `machine setup` and `machine admin resend`.', 'machine join <relay> --policy local'],
  [['join', '--policy', 'x'], '--policy must be "admin" or "local", got "x".', 'machine join --policy admin'],
  [['list', '--count', '3'], '--count only applies to `machine ping`.', 'machine ping <machine> --count 3'],
  [['list', '--advertise', 'h'], '--advertise only applies to `machine daemon`.', 'machine daemon --advertise h'],
  [['list', '--quiet'], '--quiet only applies to `machine cli self-check`.', 'machine cli self-check --quiet'],
  [['list', '--force-register'], '--force-register only applies to `machine cli register`.', 'machine cli register --force-register'],
  [['list', '--width', '80'], '--width only applies to `machine log --follow`.', 'machine log --follow --width 80'],
  [['list', '--keep', '3'], '--keep only applies to `machine audit prune`.', 'machine audit prune --keep 3'],
  [['list', '--active'], '--active only applies to `machine audit verify`.', 'machine audit verify --active'],
  [['list', '--follow'], '--follow only applies to `machine log` and `machine cli logs`.', 'machine log --follow'],
  [['list', '--full-access'], '--full-access only applies to `machine admin login`.', 'machine admin login --full-access'],
  [['list', '--no-distribute'], '--no-distribute only applies to `machine admin sign-policy`.', 'machine admin sign-policy <draft.json> --no-distribute'],
  [['list', '--no-start'], '--no-start only applies to `machine startup enable`, `machine join` and `machine setup`.', 'machine startup enable --no-start'],
  [['join', '--no-start'], '--no-start needs --auto-startup on `machine join` and `machine setup`.', 'machine join --auto-startup --no-start'],
  [['list', '--auto-startup'], '--auto-startup only applies to `machine join` and `machine setup`.', 'machine startup enable'],
  [['list', '--prompt-timeout', '0'], '--prompt-timeout must be a whole number of seconds from 1 to 3600, got "0".', 'machine list --prompt-timeout 120'],
  [['list', '--prompt-timeout', '30'], '--prompt-timeout only applies to the commands that ask a question.', 'machine admin approve --prompt-timeout 30'],
  [['daemon', '--peer-port', 'x'], '--peer-port must be a port number (0 to 65535), got "x".', 'machine daemon --peer-port <0-65535>'],
  [['daemon', '--api-port', '70000'], '--api-port must be a port number (0 to 65535), got "70000".', 'machine daemon --api-port <0-65535>'],
  // The commands that own their flag checks.
  [['admin', 'block', 'm', '--times', '3', '--', 'x'], '--times does not apply to `machine admin block`: a block has no lifetime.', 'machine admin block <machine> -- <command>'],
  [['policy', 'block', '--peer', 'd', '--', 'x'], '--peer does not apply to `machine policy block`: a block is machine-wide.', 'machine policy allow --peer <machine> -- <command>'],
  [['list', '--dry-run'], '--dry-run only applies to `machine install <id>`.', 'machine install <id> --dry-run'],
  [['install', 'suspend', '--minutes', '30'], '--minutes only applies to `machine install idle-suspend`.', 'machine install idle-suspend --minutes 30'],
  [['install', 'idle-suspend', '--check', '--rdp-minutes', '30'], '--rdp-minutes sets what is installed: not with --check.', 'machine install idle-suspend --rdp-minutes 30'],
  [['install', '--refresh'], '--refresh needs an id.', 'machine install <id> --refresh'],
  [['install', 'status', '--refresh'], '`machine install status` takes no --refresh.', 'machine install <id> --refresh'],
  [['list', '--outcome', 'ran'], '--outcome only applies to `machine log`.', 'machine log --outcome ran'],
];

describe('usage errors: [fail] cause, Fix: the command to type, at most three lines', () => {
  it.each(CASES)('%j', async (args, cause, fix) => {
    expectUsage(await usage(args), cause, fix);
  });

  it('a passphrase on the command line is refused, the fix is the same command without it', async () => {
    const lines = await usage(['admin', 'revoke', 'laptop', '--passphrase', 'x']);
    expectUsage(lines, 'a passphrase is never taken from the command line.', `machine admin revoke laptop --config-dir ${root}`);
    expect((await usage(['admin', 'revoke', 'laptop', '--passphrase=x'])).join('\n')).not.toContain('=x');
  });

  it('"--" on a command that takes no command line: the fix is the command line without it', async () => {
    expectUsage(await usage(['list', '--', 'x']), '"--" only introduces a command line on `machine run`, `machine distribute`, `machine admin|policy allow` and `machine admin|policy block`.', `machine list --config-dir ${root}`);
  });

  it('--advertise: the cause is the first sentence of the validator, the expected form is the fix', async () => {
    const lines = await usage(['daemon', '--advertise', 'a b']);
    expect(lines[0]).toMatch(/^\[fail\] --advertise "a b": .+\.$/);
    expect(lines[0]).not.toContain('Expected');
    expect(lines[1]).toBe('Fix: machine daemon --advertise <host[:port]>');
    expect(lines.length).toBeLessThanOrEqual(3);
  });

  it('a topic of the help: an unknown option points to the help of that command', async () => {
    expectUsage(await usage(['admin', '--bogus']), 'unknown option "--bogus".', 'machine help admin');
  });

  it('`machine alias` was removed: the cause and the command that replaces it', async () => {
    expectUsage(await usage(['alias', 'set', 'a', 'b']), 'local aliases were removed: `machine alias` no longer exists.', 'machine admin alias set <alias> <machine>');
    expectUsage(await usage(['help', 'alias']), 'local aliases were removed: `machine alias` no longer exists.', 'machine admin alias set <alias> <machine>');
  });

  it('an unknown help topic: the cause and the command that lists them', async () => {
    expectUsage(await usage(['help', 'frobnicate']), 'unknown help topic "frobnicate".', 'machine --help');
    expectUsage(await usage(['help', 'admin', 'frobnicate']), 'unknown admin subcommand "frobnicate".', 'machine admin --help');
  });

  it('machine run --json: the document of the refusal carries the cause and the fix, stderr the same three lines', async () => {
    const r = await cliRaw(root, ['run', 'm', '--list', '--json', '--', 'x']);
    expect(r.code).toBe(2);
    const doc = JSON.parse(r.out) as { type: string; code: string; message: string };
    expect(doc).toMatchObject({ type: 'error', code: 'usage' });
    expect(doc.message).toBe('--list does not apply to `machine run`. Fix: machine admin allow <machine> --list');
    expect(r.err.split('\n')[0]).toBe('[fail] --list does not apply to `machine run`.');
  });

  it('every cause is one sentence and no screen holds a usage block', async () => {
    for (const [args] of CASES) {
      const lines = await usage(args);
      expect(lines[0]?.endsWith('.'), args.join(' ')).toBe(true);
      expect(lines.join('\n'), args.join(' ')).not.toMatch(/Usage:|usage:/);
    }
  });
});
