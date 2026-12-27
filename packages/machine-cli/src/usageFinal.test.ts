import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliRaw } from './testing.js';

// B6e: the last usage errors that were `[fail] <cause>` alone (join/setup flags, machine admin, batch-allow, --explain-pattern, machine run stdin declaration, --days, ...)
// are `[fail] <cause>.`, `Fix: <the exact command>` and the Details line. Pure: the checks run before any daemon, port, relay, key or terminal is reached.

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-usagefinal-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function refused(args: string[], code: number): Promise<string[]> {
  const r = await cliRaw(root, args);
  expect(r.code, r.err).toBe(code);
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
}

const SHELL = 'unknown shell "zsh": expected one of cmd, ps, bash, sh.';
const FAMILY = '--stdin-chars: "nope" is not a family (letters, digits, space, punct, explicit characters such as slash or dquote, json, utf8-text; xml is not built): see `machine admin allow --help`';
const STDIN ='--stdin-format text --stdin-chars letters+digits+space';

// [command line, cause, fix, exit code]
const CASES: Array<[string[], string, string, number]> = [
  // machine join / setup
  [['join', '--log', 'x'], '`machine join --log` takes no other argument.', 'machine join --log', 2],
  [['join', 'relay.example.com', '--via', '1.2.3.4:5'], '--via replaces the relay: it cannot be combined with a relay argument or --relay.', 'machine join --via <host:port>', 2],
  [['join', '--via', '1.2.3.4:5', '--resume'], '--via has no --resume.', 'machine join --via <host:port>', 2],
  [['join', '--via', '1.2.3.4:5', '--no-wait'], '--via needs the wait: it cannot be combined with --no-wait.', 'machine join --via <host:port>', 2],
  [['join', '--via', '1.2.3.4:5', '--yes-final-code', 'ab'], '--yes-final-code does not apply to `machine join --via`.', 'machine join --via <host:port>', 2],
  [['join', '--via', 'nowhere'], 'invalid --via "nowhere": expected <host>:<port>.', 'machine join --via 192.168.1.20:47921', 2],
  [['setup', '--resume'], '`machine setup` has no --resume.', 'machine join --resume', 2],
  [['setup', '--no-wait'], '--no-wait does not apply to `machine setup`.', 'machine setup', 2],
  [['setup', '--yes-final-code', 'ab'], '--yes-final-code does not apply to `machine setup`.', 'machine setup', 2],
  [['setup', '123456'], '`machine setup` takes the relay, not a pairing code.', 'machine setup <relay-host>', 2],
  [['setup', 'a.example.com', '--relay', 'b.example.com'], 'the relay is given twice ("a.example.com" and --relay b.example.com).', 'machine setup a.example.com', 2],
  [['join', 'a.example.com', '--relay', 'b.example.com'], 'the relay is given twice ("a.example.com" and --relay b.example.com).', 'machine join a.example.com', 2],
  [['join', 'a.example.com', '--resume'], '--resume continues with the saved token: it takes no pairing code or relay argument.', 'machine join --resume', 2],
  [['join', '--resume', '--force'], '--resume and --force cannot be combined.', 'machine join --resume', 2],
  [['join', 'a.example.com', '--yes-final-code', 'ab', '--no-wait'], '--yes-final-code needs the wait: it cannot be combined with --no-wait.', 'machine join a.example.com --yes-final-code ab', 2],
  [['join', '1'.repeat(33)], 'the pairing code is longer than 32 characters.', 'machine join <pairing-code>', 2],
  [['join', '--no-wait'], '--no-wait does not apply to the LAN join.', 'machine join', 2],
  [['join', '--yes-final-code', 'ab'], '--yes-final-code does not apply to the LAN join.', 'machine join', 2],
  [['join', '123456'], 'a pairing code needs the relay.', 'machine join 123456 --relay relay.example.com', 2],
  [['join', 'a.example.com', '--timeout', 'x'], '--timeout must be a whole number of seconds from 1 to 86400, got "x".', 'machine join a.example.com --timeout 600', 2],
  // machine admin
  [['admin', '--reject'], '--reject needs the id of the candidacy; `machine admin approve` lists them.', 'machine admin approve <id> --reject', 2],
  [['admin', '--days', '3'], '--days does not apply to `machine admin` alone: it only lists.', 'machine admin approve <id> --days 3', 2],
  [['admin', 'init', 'x'], 'unexpected argument "x" for `machine admin init`.', 'machine admin init', 2],
  [['admin', 'register', 'info.json'], '`machine admin register` needs --out <bundle.json>.', 'machine admin register info.json --out bundle.json', 2],
  [['admin', 'register', 'info.json', '--out', 'b.json', '--days', 'x'], '--days must be a whole number from 1 to 3650, got "x".', 'machine admin register info.json --out b.json --days 30', 2],
  [['admin', 'approve', '--days', '0'], '--days must be a whole number from 1 to 3650, got "0".', 'machine admin approve --days 30', 2],
  [['admin', 'login'], '`machine admin login` needs the relay.', 'machine admin login --relay relay.example.com', 2],
  [['admin', 'login', '1'.repeat(33), '--relay', 'r.example.com'], 'the pairing code is empty or longer than 32 characters.', 'machine admin login <pairing-code> --relay r.example.com', 2],
  [['admin', 'approve', '--yes-final-code', 'ab'], '`machine admin approve` has no option to skip the comparison of the code.', 'machine admin approve', 2],
  [['admin', 'approve', '--resume'], '--resume, --no-wait and --timeout belong to `machine join`, not to `machine admin approve`.', 'machine admin approve', 2],
  [['admin', 'approve', '--reject'], '--reject needs the id of the candidacy; `machine admin approve` lists them.', 'machine admin approve <id> --reject', 2],
  [['admin', 'approve', ' '], 'the candidacy id is empty.', 'machine admin approve', 2],
  [['admin', 'revoke', 'laptop', '--days', '3'], '--days does not apply to `machine admin revoke`: a revocation does not expire.', 'machine admin revoke laptop', 2],
  [['admin', 'rename', 'laptop', 'new', '--days', '3'], '--days does not apply to `machine admin rename`: a rename keeps the expiry of the registration.', 'machine admin rename laptop new', 2],
  [['admin', 'alias', 'list', '--days', '3'], '--days does not apply to `machine admin alias`: an alias does not expire.', 'machine admin alias list', 2],
  [['peer', 'info', 'x'], 'unexpected argument "x" for `machine peer info`.', 'machine peer info', 2],
  // machine batch-allow
  [['batch-allow'], '`machine batch-allow` needs the machine the set is for, even with --check.', 'machine batch-allow <machine> --manifest <file|-> --check', 2],
  [['batch-allow', 'laptop'], '`machine batch-allow` needs --manifest <file|-> or --withdraw <set-id>.', 'machine batch-allow laptop --manifest <file|-> --check', 2],
  [['batch-allow', 'laptop', '--manifest', '-', '--shell', 'zsh'], SHELL, 'machine batch-allow laptop --manifest - --shell <cmd|ps|bash|sh>', 2],
  [['batch-allow', 'laptop', '--manifest', '-', '--check', '--ttl', '1h'], '--check validates the manifest OFFLINE: --ttl talks to the target.', 'machine batch-allow laptop --manifest - --check', 2],
  [['batch-allow', 'laptop', '--withdraw', 'abcd1234', '--ttl', '1h'], '--withdraw <set-id> only needs the machine and the id: remove --ttl.', 'machine batch-allow laptop --withdraw abcd1234', 2],
  [['batch-allow', 'laptop', '--withdraw', 'zz'], '--withdraw "zz" is not a set id.', 'machine batch-allow laptop --withdraw <set-id>', 2],
  [['batch-allow', 'laptop', '--manifest', '-', '--status', '--ttl', '1h'], '--status only READS the state of a set that was sent: --ttl and --why belong to the call that sends it.', 'machine batch-allow laptop --manifest - --status', 2],
  // machine run --explain-pattern
  [['run', '--explain-pattern', ''], '--explain-pattern needs the command to explain, as ONE quoted argument.', 'machine run --explain-pattern "task list -p ab6b11a2"', 2],
  [['run', '--explain-pattern', 'ls', '--', 'ls'], 'give the command once: either --explain-pattern "<command>" or after `--`, not both.', 'machine run --explain-pattern "ls"', 2],
  [['run', 'a', 'b', '--explain-pattern', 'ls'], 'unexpected argument "b": --explain-pattern takes at most one machine name.', 'machine run a --explain-pattern "ls"', 2],
  [['run', '--explain-pattern', 'ls', '--shell', 'zsh'], SHELL, 'machine run --explain-pattern "ls" --shell <cmd|ps|bash|sh>', 2],
  // machine run: the declaration of the stdin payload
  [['run', 'laptop', '--stdin-format', 'text', '--', 'ls'], '--stdin-format, --stdin-chars and --stdin-max declare the rule of the payload: they need --stdin.', 'machine run laptop --stdin <file|-> -- <command>', 255],
  [['run', 'laptop', '--stdin', '-', '--stdin-chars', 'letters', '--', 'ls'], '--stdin-chars and --stdin-max belong to a declaration: they need --stdin-format.', `machine run laptop --stdin - ${STDIN} -- <command>`, 255],
  [['run', 'laptop', '--stdin', '-', '--stdin-format', 'text', '--', 'ls'], '--stdin-format needs --stdin-chars <families>.', `machine run laptop --stdin - ${STDIN} -- <command>`, 255],
  [['run', 'laptop', '--stdin', '-', '--stdin-format', 'text', '--stdin-chars', 'nope', '--', 'ls'], `${FAMILY}. Nothing was sent.`, `machine run laptop --stdin - ${STDIN} -- <command>`, 255],
  [['admin', 'allow', 'laptop', '--stdin', 'text', '--stdin-chars', 'nope', '--', 'ls'], `${FAMILY}. Nothing was signed.`, 'machine admin allow laptop --stdin text --stdin-chars letters+digits+space -- <command>', 2],
  [['policy', 'allow', '--stdin', 'text', '--stdin-chars', 'nope', '--', 'ls'], `${FAMILY}. Nothing was signed.`, 'machine policy allow --stdin text --stdin-chars letters+digits+space -- <command>', 2],
];

describe('the last usage errors that were a cause alone (B6e)', () => {
  it.each(CASES)('%j', async (args, cause, fix, code) => {
    expectUsage(await refused(args, code), cause, fix);
  });
});
