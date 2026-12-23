import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SignedPolicy } from '@wadeck-app/machine-core';
import { policyRecordFile } from './adminAllow.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { cli, cliRaw, provision, acknowledgeSignedPolicies } from './testing.js';

// `machine admin block` (deny-list.md, section 5, DL-1, DL-7, DL-8, DL-13, DL-14): the next policy of ONE machine with a block added or removed, shown as a
// difference with the overlap and the size, confirmed, signed with the admin passphrase. A is the admin machine "desktop", B is "laptop" (policy v1: `echo listed`).

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const OTHER = SHELL === 'cmd' ? 'sh' : 'cmd';
const yes = async () => 'y';
const no = async () => 'n';
const now = () => Math.floor(Date.now() / 1000);

let root: string;
let a: string;
let b: string;
let pass: string;
let counter = 0;

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-block-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  counter = 0;
});
afterEach(() => {
  acknowledgeSignedPolicies(false);
  rmSync(root, { recursive: true, force: true });
});

const out = (): string => join(root, `block-${++counter}.json`);
const block = (args: string[], ask: (label: string) => Promise<string> = yes, file: string | undefined = out()) =>
  cli(a, ['admin', 'block', 'laptop', ...(file === undefined ? [] : ['--out', file]), ...args], async () => pass, { ask });
const record = (): SignedPolicy => JSON.parse(readFileSync(policyRecordFile(a, readMachine(b).uuid), 'utf8')) as SignedPolicy;

describe('machine admin block <machine> -- <command>', () => {
  it('builds the next version with the block, shows the difference, the overlap and the size, asks y/N then the passphrase, signs, and writes the file', async () => {
    const asked: string[] = [];
    const prompts: string[] = [];
    const file = out();
    const r = await cli(a, ['admin', 'block', 'laptop', '--shell', SHELL, '--out', file, '--', 'echo blocked'], async (l) => (prompts.push(l), pass), { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code, r.err).toBe(0);
    expect(r.out).not.toMatch(/Policy for/);
    expect(r.out).toContain(`+ block ${SHELL}  "echo blocked"`);
    // The size, the version and the rollout of the deny list are facts for the log, not for the screen.
    expect(r.out).not.toMatch(/KiB|version 4|in force only once/);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatch(/Sign on the last verified copy without reading laptop/);
    expect(asked[1]).toMatch(/Block this on "laptop".*policy version 2/);
    expect(prompts).toHaveLength(1);
    const signed = JSON.parse(readFileSync(file, 'utf8')) as SignedPolicy;
    expect(signed.body).toMatchObject({ v: 4, version: 2, baseVersion: 1, target: readMachine(b).uuid, defaults: [{ shell: SHELL, command: 'echo listed' }], deny: [{ shell: SHELL, command: 'echo blocked' }] });
    // The record of the admin machine is the base of the next edit.
    expect(record().body.version).toBe(2);
    // The target accepts it as it is and stores it apart (Q1).
    expect((await cli(b, ['policy', 'install', file])).code).toBe(0);
    expect(existsSync(join(b, 'policy-deny.json'))).toBe(true);
    expect(loadNetwork(b, now()).policy?.deny).toEqual([{ shell: SHELL, command: 'echo blocked' }]);
    expect(r.out + r.err).not.toContain(pass);
  });

  it('--reason is stored, shown, and printable ASCII of 1 to 120 characters (refused before anything is asked, with the fix)', async () => {
    const r = await block(['--shell', SHELL, '--reason', 'never on the NAS', '--', 'echo blocked']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('(reason: never on the NAS)');
    expect(record().body.deny).toEqual([{ shell: SHELL, command: 'echo blocked', reason: 'never on the NAS' }]);
    const asked: string[] = [];
    const long = await block(['--shell', SHELL, '--reason', 'x'.repeat(121), '--', 'echo other'], async (l) => (asked.push(l), 'y'));
    expect(long.code).toBe(1);
    expect(long.err).toMatch(/reason/);
    expect(long.err).toMatch(/120/);
    expect(long.err).toMatch(/Nothing was signed/);
    expect(asked).toHaveLength(0);
    const accent = await block(['--shell', SHELL, '--reason', 'pas ce soir é', '--', 'echo other']);
    expect(accent.code).toBe(1);
    expect(accent.err).toMatch(/printable ASCII/);
    expect(record().body.version).toBe(2);
  });

  it('a typed block shows the template with what it blocks and what it does NOT block', async () => {
    const r = await block(['--shell', 'sh', '--', 'kill <p:int(1,99)>']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/Typed block \(shell sh\)/);
    expect(r.out).toMatch(/blocked: kill /);
    expect(r.out).toMatch(/NOT blocked/);
    expect(r.out).toContain('[typed]');
    expect(record().body.deny).toEqual([{ shell: 'sh', template: 'kill <p:int(1,99)>' }]);
  });

  it('names the allow entries the block now refuses (DL-8): they stay in the list but can never run', async () => {
    const r = await block(['--shell', SHELL, '--', 'echo listed']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/\[warn\] this block refuses 1 entry that is allowed now/);
    expect(r.out).toContain(`default list #1 ${SHELL}  "echo listed"`);
  });

  it('says when nothing allowed matches the block, and names the same text allowed under ANOTHER shell with the exact next flag (DL-8)', async () => {
    const allowOther = await cli(a, ['admin', 'allow', 'laptop', '--shell', OTHER, '--out', out(), '--', 'echo listed'], async () => pass, { ask: yes });
    expect(allowOther.code, allowOther.err).toBe(0);
    const r = await block(['--shell', SHELL, '--', 'echo never-allowed']);
    expect(r.out).not.toMatch(/refuses \d+ entr/);
    expect(r.out).not.toMatch(/no entry of the allow lists/);
    const same = await block(['--shell', SHELL, '--', 'echo listed']);
    expect(same.code, same.err).toBe(0);
    expect(same.out).toContain(`is also allowed under the shell ${OTHER}`);
    expect(same.out).toContain(`add --shell ${OTHER}`);
  });

  it('already blocked: nothing is signed, the message says so and how to see the list', async () => {
    expect((await block(['--shell', SHELL, '--', 'echo blocked'])).code).toBe(0);
    const again = await block(['--shell', SHELL, '--', 'echo blocked']);
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/already blocked on "laptop"/);
    expect(again.out).toMatch(/Nothing was signed/);
    expect(again.out).toMatch(/machine admin allow laptop --list/);
    expect(record().body.version).toBe(2);
  });

  it('not confirmed: nothing is signed or sent', async () => {
    const file = out();
    const r = await block(['--shell', SHELL, '--', 'echo blocked'], no, file);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not confirmed/);
    expect(existsSync(file)).toBe(false);
    expect(record().body.version).toBe(1);
  });

  it('no --shell and no known platform for the target: refused with the cause and the block fix, nothing is signed', async () => {
    const r = await block(['--', 'echo blocked']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('[fail] the platform of "laptop" is not known on this machine, so its shell is not guessed (a command signed with the wrong shell is refused as not-listed, or cannot run there)\nFix: machine admin block laptop --shell <cmd|ps|sh|bash> -- <command> (cmd or ps on Windows, sh or bash on Linux or macOS), or once for every command: machine peer connect laptop --shell <shell>\n');
    expect(record().body.version).toBe(1);
  });

  it('without a command, or with an invalid text, fails with the usage or the cause, before anything is asked', async () => {
    const asked: string[] = [];
    const none = await cli(a, ['admin', 'block', 'laptop'], async () => pass, { ask: async (l) => (asked.push(l), 'y') });
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/^\[fail\] `machine admin block` needs a command\.\nFix: machine admin block laptop -- <command>\n/);
    const incomplete = await cli(a, ['admin', 'block', 'laptop', '--shell', 'sh', '--', 'kill <p:int(1,99'], async () => pass, { ask: async (l) => (asked.push(l), 'y') });
    expect(incomplete.code).not.toBe(0);
    expect(incomplete.err + incomplete.out).toMatch(/Nothing was signed/);
    expect(asked).toHaveLength(0);
  });

  it('a block has no lifetime and no input (DL-4, DL-5): those flags are refused with the reason', async () => {
    for (const flag of [['--times', '3'], ['--for', '1h'], ['--until', '2027-01-01']]) {
      const r = await cliRaw(a, ['admin', 'block', 'laptop', ...flag, '--', 'echo blocked']);
      expect(r.code, flag.join(' ')).toBe(2);
      expect(r.err).toMatch(/a block has no lifetime/);
    }
    const stdin = await cliRaw(a, ['admin', 'block', 'laptop', '--stdin', 'json', '--stdin-chars', 'letters', '--', 'echo blocked']);
    expect(stdin.code).toBe(2);
    expect(stdin.err).toMatch(/a block judges the command text only/);
    const renew = await cliRaw(a, ['admin', 'block', 'laptop', '--renew', '--', 'echo blocked']);
    expect(renew.code).toBe(2);
  });

  it('--json prints one document and the questions go to stderr', async () => {
    const r = await block(['--shell', SHELL, '--json', '--', 'echo blocked']);
    expect(r.code, r.err).toBe(0);
    const doc = JSON.parse(r.out) as { kind: string; version: number };
    expect(doc).toMatchObject({ kind: 'signed', version: 2 });
    expect(r.err).toContain(`+ block ${SHELL}  "echo blocked"`);
  });
});

describe('machine admin block --remove', () => {
  beforeEach(async () => {
    expect((await block(['--shell', SHELL, '--reason', 'first', '--', 'echo one'])).code).toBe(0);
    expect((await block(['--shell', SHELL, '--', 'echo two'])).code).toBe(0);
  });

  it('by text: signs the next version without that block and says that it WIDENS what the machine can run', async () => {
    const r = await block(['--remove', '--shell', SHELL, '--', 'echo one']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`- block ${SHELL}  "echo one"`);
    expect(r.out).toMatch(/this WIDENS what "laptop" can run/);
    expect(record().body.deny).toEqual([{ shell: SHELL, command: 'echo two' }]);
    expect(record().body.version).toBe(4);
  });

  it('by index: the number that --list shows', async () => {
    const r = await block(['--remove', '--index', '2']);
    expect(r.code, r.err).toBe(0);
    expect(record().body.deny).toEqual([{ shell: SHELL, command: 'echo one', reason: 'first' }]);
  });

  it('removing the last block goes back to a policy a build without the deny list reads (version 1) and still says it widens', async () => {
    expect((await block(['--remove', '--index', '1'])).code).toBe(0);
    const last = await block(['--remove', '--index', '1']);
    expect(last.code, last.err).toBe(0);
    expect(last.out).toMatch(/this WIDENS/);
    expect(record().body.deny).toBeUndefined();
    expect(record().body.v).toBe(1);
  });

  it('not blocked, bad index and ambiguous text are said with the cause and the fix; nothing is signed', async () => {
    const missing = await block(['--remove', '--shell', SHELL, '--', 'echo nope']);
    expect(missing.code).toBe(0);
    expect(missing.err).toMatch(/is not blocked on "laptop"/);
    expect(missing.err).toMatch(/machine admin allow laptop --list/);
    const bad = await block(['--remove', '--index', '9']);
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/there is no block number 9/);
    expect(bad.err).toMatch(/machine admin allow laptop --list/);
    // The same text blocked under two shells: say which one.
    expect((await block(['--shell', OTHER, '--', 'echo two'])).code).toBe(0);
    const ambiguous = await block(['--remove', '--', 'echo two']);
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.err).toMatch(/matches several blocks/);
    expect(ambiguous.err).toMatch(/--index/);
    expect(ambiguous.err).toContain('#2');
    expect(ambiguous.err).toContain('#3');
    expect(record().body.version).toBe(4);
  });

  it('--remove needs a command or --index, and refuses both together', async () => {
    const none = await cliRaw(a, ['admin', 'block', 'laptop', '--remove']);
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/^\[fail\] `machine admin block` needs a command\.\nFix: machine admin block laptop -- <command>\n/);
    const both = await cliRaw(a, ['admin', 'block', 'laptop', '--remove', '--index', '1', '--', 'echo one']);
    expect(both.code).toBe(2);
    expect(both.err).toMatch(/--index replaces the command/);
  });
});

describe('the list shows the blocks (DL-14, section 5)', () => {
  it('admin allow --list prints a Blocked section after the allow lists, numbered, with the size line; --json carries `blocked`', async () => {
    expect((await block(['--shell', SHELL, '--reason', 'first', '--', 'echo one'])).code).toBe(0);
    expect((await block(['--shell', 'sh', '--', 'kill <p:int(1,99)>'])).code).toBe(0);
    const r = await cli(a, ['admin', 'allow', 'laptop', '--list']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('Blocked (wins over every allow, for every peer):');
    expect(r.out).toContain(`#1 ${SHELL}  "echo one"  (reason: first)`);
    expect(r.out).toContain('#2 sh  "kill <p:int(1,99)>"  [typed]');
    expect(r.out.indexOf('Blocked')).toBeGreaterThan(r.out.indexOf('#1 ' + SHELL + '  "echo listed"'));
    expect(r.out).toMatch(/policy size: /);
    const json = await cli(a, ['admin', 'allow', 'laptop', '--list', '--json']);
    expect((JSON.parse(json.out) as { blocked: unknown[] }).blocked).toEqual([
      { index: 1, shell: SHELL, text: 'echo one', typed: false, reason: 'first' },
      { index: 2, shell: 'sh', text: 'kill <p:int(1,99)>', typed: true },
    ]);
  });

  it('a policy without a block shows no Blocked section', async () => {
    const r = await cli(a, ['admin', 'allow', 'laptop', '--list']);
    expect(r.out).not.toContain('Blocked');
  });

  it('admin allow of a blocked command is refused at signing with the way out (DL-7), nothing signed', async () => {
    expect((await block(['--shell', SHELL, '--', 'echo blocked'])).code).toBe(0);
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--out', out(), '--', 'echo blocked'], async () => pass, { ask: yes });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/is blocked on/);
    expect(r.err).toMatch(/machine admin block laptop --remove --index 1/);
    expect(record().body.version).toBe(2);
  });
});

describe('on this machine (the admin machine is the target)', () => {
  it('installs the policy directly, stored apart from policy.json', async () => {
    const r = await cli(a, ['admin', 'block', 'desktop', '--shell', SHELL, '--', 'echo blocked'], async () => pass, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/\[ok\] in force on this machine/);
    expect(existsSync(join(a, 'policy-deny.json'))).toBe(true);
    expect(existsSync(join(a, 'policy.json'))).toBe(false);
    expect(loadNetwork(a, now()).policy?.deny).toEqual([{ shell: SHELL, command: 'echo blocked' }]);
  });

  it('in policy mode local it is refused, naming `machine policy block`; nothing is asked or signed', async () => {
    const enabled = await cli(a, ['policy', 'local', 'enable'], async () => 'a local passphrase of 20+ chars', { ask: async (l) => (l.includes('Hint') ? '' : 'y') });
    expect(enabled.code, enabled.err).toBe(0);
    const asked: string[] = [];
    const r = await cli(a, ['admin', 'block', 'desktop', '--shell', SHELL, '--', 'echo blocked'], async () => pass, { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/manages its own allow list/);
    expect(r.err).toMatch(/machine policy block/);
    expect(asked).toHaveLength(0);
  });
});

describe('help (DL-14: no alias, `block` under the groups admin and policy)', () => {
  it('the group help and the sub help list it', async () => {
    const group = await cliRaw(a, ['admin', '--help']);
    expect(group.out).toMatch(/block <machine>/);
    const sub = await cliRaw(a, ['admin', 'block', '--help']);
    expect(sub.code).toBe(0);
    expect(sub.out).toContain('--reason');
    expect(sub.out).toContain('--remove');
    expect(sub.out).toMatch(/ONE typed block/);
    expect(sub.out).toMatch(/WIDENS|widens/);
  });
  it('the global help names the command', async () => {
    const r = await cliRaw(a, ['--help']);
    expect(r.out).toContain('admin block <machine> -- <command>');
  });
});
