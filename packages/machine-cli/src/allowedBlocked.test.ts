import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allowedAnswer } from './allowedAnswer.js';
import { acknowledgeSignedPolicies, cli, provision } from './testing.js';

// Deny list, stage 2, display (deny-list.md section 5): `machine allowed` and the answer of the daemon show the Blocked entries, read-only.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const now = () => Math.floor(Date.now() / 1000);

let root: string;
let a: string;
let b: string;
let pass: string;
let n = 0;

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-allowed-blocked-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(() => {
  acknowledgeSignedPolicies(false);
  rmSync(root, { recursive: true, force: true });
});

const block = (args: string[]) => cli(a, ['admin', 'block', 'laptop', '--out', join(root, `o${++n}.json`), ...args], async () => pass, { ask: async () => 'y' });

describe('machine allowed <machine>', () => {
  it('lists the blocks after the allowed entries for a machine signed here, numbered, with the reason; --json carries `blocked`', async () => {
    expect((await block(['--shell', SHELL, '--reason', 'no way', '--', 'echo blocked'])).code).toBe(0);
    expect((await block(['--shell', 'sh', '--', 'kill <p:int(1,99)>'])).code).toBe(0);
    const text = await cli(a, ['allowed', 'laptop']);
    expect(text.code, text.err).toBe(0);
    expect(text.out).toContain('Blocked (wins over every allow, for every peer):');
    expect(text.out).toContain(`#1 ${SHELL}  "echo blocked"  (reason: no way)`);
    expect(text.out).toContain('#2 sh  "kill <p:int(1,99)>"  [typed]');
    expect(text.out.indexOf('Blocked')).toBeGreaterThan(text.out.indexOf('"echo listed"'));
    const json = JSON.parse((await cli(a, ['allowed', 'laptop', '--json'])).out) as { blocked: unknown[]; defaults: unknown[] };
    expect(json.blocked).toEqual([
      { index: 1, shell: SHELL, text: 'echo blocked', typed: false, reason: 'no way' },
      { index: 2, shell: 'sh', text: 'kill <p:int(1,99)>', typed: true },
    ]);
    expect(json.defaults).toHaveLength(1);
  });

  it('a policy without a block prints no Blocked section and `blocked` is an empty list in --json (a stable shape)', async () => {
    const text = await cli(a, ['allowed', 'laptop']);
    expect(text.out).not.toContain('Blocked');
    expect((JSON.parse((await cli(a, ['allowed', 'laptop', '--json'])).out) as { blocked: unknown[] }).blocked).toEqual([]);
  });

  it('nothing is written, asked or signed: it needs no passphrase', async () => {
    expect((await block(['--shell', SHELL, '--', 'echo blocked'])).code).toBe(0);
    const r = await cli(a, ['allowed', 'laptop'], async () => {
      throw new Error('no passphrase expected');
    });
    expect(r.code, r.err).toBe(0);
  });
});

describe('the daemon answer of the Allowed page', () => {
  it('carries the blocks of a policy next to its lists, and nothing for a policy without a block (optional field)', async () => {
    const plain = allowedAnswer(a, now());
    if (!plain.initialized) {
      throw new Error(plain.message);
    }
    expect(plain.machines.find((m) => m.name === 'laptop')?.policy?.blocked).toBeUndefined();
    expect((await block(['--shell', SHELL, '--reason', 'no way', '--', 'echo blocked'])).code).toBe(0);
    const answer = allowedAnswer(a, now());
    if (!answer.initialized) {
      throw new Error(answer.message);
    }
    const laptop = answer.machines.find((m) => m.name === 'laptop');
    expect(laptop?.policy?.blocked).toEqual([{ index: 1, shell: SHELL, text: 'echo blocked', typed: false, reason: 'no way' }]);
    // The allow rows are not touched: the page selects rows from `lists`, never from the blocks.
    expect(laptop?.policy?.lists[0]?.entries.map((e) => e.text)).toEqual(['echo listed']);
  });
});
