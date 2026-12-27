import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliRaw } from './testing.js';

// B6d: the usage errors that were `[fail] <cause>` alone (unknown shell, invalid --address, the wait / ask flags of `machine run`, `machine peer connect` with nothing to set, ...)
// are `[fail] <cause>.`, `Fix: <the exact command>` and the Details line. Pure: the checks run before any daemon, port, relay, key or terminal is reached.

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-usagerem-'));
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
const ADDR = (v: string): string => `invalid --address "${v}": expected <host>:<port>.`;
const A = '--address 192.168.1.20:47921';

// [command line, cause, fix, exit code]
const CASES: Array<[string[], string, string, number]> = [
  // unknown shell: one helper for every command
  [['admin', 'allow', 'laptop', '--shell', 'zsh', '--', 'ls'], SHELL, 'machine admin allow laptop --shell <cmd|ps|bash|sh> -- <command>', 2],
  [['admin', 'block', 'laptop', '--shell', 'zsh', '--', 'ls'], SHELL, 'machine admin block laptop --shell <cmd|ps|bash|sh> -- <command>', 2],
  [['policy', 'allow', '--shell', 'zsh', '--', 'ls'], SHELL, 'machine policy allow --shell <cmd|ps|bash|sh> -- <command>', 2],
  [['policy', 'block', '--shell', 'zsh', '--', 'ls'], SHELL, 'machine policy block --shell <cmd|ps|bash|sh> -- <command>', 2],
  [['peer', 'connect', 'laptop', '--shell', 'zsh'], SHELL, 'machine peer connect laptop --shell <cmd|ps|bash|sh>', 2],
  [['run', 'laptop', '--shell', 'zsh', '--', 'ls'], SHELL, 'machine run laptop --shell <cmd|ps|bash|sh> -- <command>', 255],
  // invalid --address
  [['ping', 'laptop', '--address', 'nowhere'], ADDR('nowhere'), `machine ping laptop ${A}`, 2],
  [['peer', 'connect', 'laptop', '--address', 'http://x:1'], ADDR('http://x:1'), `machine peer connect laptop ${A}`, 2],
  [['admin', 'allow-set', 'laptop', 'abcdef12', '--deny', '--address', 'nowhere'], ADDR('nowhere'), `machine admin allow-set laptop abcdef12 ${A} --deny`, 2],
  [['run', 'laptop', '--address', 'nowhere', '--', 'ls'], ADDR('nowhere'), `machine run laptop ${A} -- <command>`, 255],
  // machine run: the wait flags and the ask flags
  [['run', 'laptop', '--no-wait', '--wait', '30s', '--', 'ls'], '--no-wait (fail at once) and --wait (wait up to a duration) contradict each other: remove one of them.', 'machine run laptop --no-wait -- <command>', 255],
  [['run', 'laptop', '--on-refusal', 'maybe', '--', 'ls'], '--on-refusal "maybe" is not a choice: use --on-refusal wait (hold the request until the owner answers) or --on-refusal fail (refuse at once).', 'machine run laptop --on-refusal wait -- <command>', 255],
  [['run', 'laptop', '--times', '2', '--for', '1h', '--', 'ls'], 'give only one of --times and --for (an entry is limited by a number of calls or by a duration, `--for permanent` means no limit); the owner decides anyway.', 'machine run laptop --for 1h -- <command>', 255],
  [['run', 'laptop', '--why', '', '--', 'ls'], '--why is empty: give a short sentence, or leave the flag out.', 'machine run laptop --why "<reason>" -- <command>', 255],
  [['run', 'laptop', '--no-wait', '--times', '2', '--', 'ls'], '--times, --for and --why are what you ask the OWNER of the target, who only sees a request that is HELD: this run does not wait (--no-wait, --on-refusal fail or the machine setting `machine run-defaults`), so nobody would read them.', 'machine run laptop --wait 10m --times 2 -- <command>', 255],
  // machine audit
  [['audit', 'verify', 'x'], 'unexpected argument "x" for `machine audit verify`.', 'machine audit verify', 2],
  [['audit', 'prune', 'x'], 'unexpected argument "x" for `machine audit prune`.', 'machine audit prune --keep 20', 2],
  [['audit', 'verify', '--keep', '3'], '--keep only applies to `machine audit prune`.', 'machine audit prune --keep 3', 2],
  [['audit', 'prune', '--keep', '3', '--active'], '--segment and --active only apply to `machine audit verify`.', 'machine audit verify --active', 2],
  [['audit', 'verify', '--dry-run'], '--dry-run does not apply to `machine audit verify`: it only reads.', 'machine audit verify', 2],
  [['audit', 'verify', '--yes'], '--yes only applies to `machine audit prune`.', 'machine audit prune --keep <n> --yes', 2],
  [['audit', 'verify', '--active', '--segment', '2'], '--active and --segment cannot be combined.', 'machine audit verify --active', 2],
  [['audit', 'verify', '--segment', 'x'], '--segment must be a whole number (0 or more), got "x".', 'machine audit verify --segment 0', 2],
  [['audit', 'prune'], '`machine audit prune` needs --keep <n>.', 'machine audit prune --keep 20', 2],
  [['audit', 'prune', '--keep', 'x'], '--keep must be a whole number (0 or more), got "x".', 'machine audit prune --keep 20', 2],
  // machine discovery, hold-limits, run-defaults
  [['discovery', 'frob'], 'unknown discovery command "frob".', 'machine discovery --help', 2],
  [['discovery', 'scan', 'x'], 'unexpected argument "x" for `machine discovery scan`.', 'machine discovery scan', 2],
  [['hold-limits', '--reset', '--per-peer', '3'], '--reset stands alone: it deletes the setting.', 'machine hold-limits --reset', 2],
  [['run-defaults', '--reset', '--wait', '5m'], '--reset stands alone: it deletes the setting.', 'machine run-defaults --reset', 2],
  // machine admin key, share-key, cli, install, admin invite, requests, ping
  [['admin', 'key', '--days', '3'], '--days, --list and --remove do not apply to `machine admin key`.', 'machine admin key list', 2],
  [['admin', 'share-key', '--all'], 'unknown option "--all" for `machine admin share-key`.', 'machine admin share-key --to <machine>,<machine>', 2],
  [['admin', 'share-key', '--to', 'a', '--days', '3'], '--days does not apply to `machine admin share-key`: a copy of the admin key has no expiry of its own.', 'machine admin share-key --to a', 2],
  [['admin', 'share-key', '--to', 'a,,b'], '--to names an empty machine.', 'machine admin share-key --to <machine>[,<machine>...]', 2],
  [['cli', 'version', '--quiet'], '--quiet only applies to `machine cli self-check`.', 'machine cli self-check --quiet', 2],
  [['cli', 'version', '--follow'], '--follow only applies to `machine cli logs`.', 'machine cli logs --follow', 2],
  [['install', 'nope'], 'unknown installable "nope".', 'machine install', 2],
  [['admin', 'invite', '--close', '--minutes', '5'], '--close takes no other option: it closes the window that is open.', 'machine admin invite --close', 2],
  [['requests', 'laptop', '--history'], '--history, --since, --event and --peer are local only.', 'machine requests --history', 2],
  [['requests', '--all', '--address', '1.2.3.4:5'], '--address names the address of ONE machine: it cannot be used with --all.', 'machine requests <machine> --address 1.2.3.4:5', 2],
  [['requests', 'laptop', '--limit', '0'], '--limit must be a whole number from 1 to 100 for a remote list, got "0".', 'machine requests laptop --limit 20', 2],
  [['requests', 'laptop', '--deny', 'abcd1234', '--limit', '3'], '--deny takes only the id (and --reason).', 'machine requests laptop --deny abcd1234', 2],
  [['ping', '--count', '3'], '--count only applies to `machine ping <machine>`.', 'machine ping <machine> --count 3', 2],
  [['ping', '--address', '1.2.3.4:5'], '--address only applies to `machine ping <machine>`.', 'machine ping <machine> --address 1.2.3.4:5', 2],
  [['ping', '--wake'], '--wake applies to `machine ping <machine>`.', 'machine ping <machine> --wake', 2],
  [['ping', 'laptop', '--count', '99'], '--count must be a whole number from 1 to 10, got "99".', 'machine ping laptop --count 4', 2],
  // machine peer connect
  [['peer', 'connect', 'laptop', '--shell', 'sh', '--no-shell'], '--shell and --no-shell cannot be combined.', 'machine peer connect laptop --shell <cmd|ps|bash|sh>', 2],
  [['peer', 'connect', 'laptop', '--show', '--remove'], '--show and --remove cannot be combined.', 'machine peer connect laptop --show', 2],
  [['peer', 'connect', 'laptop', '--show', '--shell', 'sh'], '--show takes no setting.', 'machine peer connect laptop --show', 2],
  [['peer', 'connect', 'laptop', '--type', 'zzz'], '--type must be one of direct, ping-if-not-reachable-magic-packet, got "zzz".', 'machine peer connect laptop --type direct', 2],
  [['peer', 'connect', 'laptop', '--wake-broadcast', 'x'], '--wake-broadcast must be an IPv4 address, got "x".', 'machine peer connect laptop --wake-broadcast 192.168.1.255', 2],
  [['wake-info', '--json'], '--json does not apply to `machine wake-info`: it is a checklist for a person.', 'machine wake-info <machine>', 2],
  // machine peer connect with nothing to set
  [['peer', 'connect', 'laptop'], 'nothing to set.', 'machine peer connect laptop --address <host:port>', 2],
];

describe('the usage errors that were a cause alone (B6d)', () => {
  it.each(CASES)('%j', async (args, cause, fix, code) => {
    expectUsage(await refused(args, code), cause, fix);
  });
});
