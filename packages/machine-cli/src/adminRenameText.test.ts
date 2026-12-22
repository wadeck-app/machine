import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runRename } from './adminRename.js';
import type { DistributionReport } from './distribute.js';
import { provision } from './testing.js';

// The words of `machine admin rename`: what was decided, to whom, delivered or not. Fakes only: no relay, no daemon, no terminal.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '');

let root: string;
let a: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-renametext-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const deliveredTo = (name: string): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid: 'x', toName: name, kind: 'self-registration', outcome: 'installed', ms: 5 }] });

function run(extra: Partial<Parameters<typeof runRename>[1]> = {}, to = 'box') {
  const said: string[] = [];
  const details: string[] = [];
  const asked: string[] = [];
  const done = runRename(a, {
    reference: 'laptop',
    newName: to,
    prompt: async () => passphrase,
    ask: async (l) => (asked.push(l), 'y'),
    say: (t) => void said.push(t),
    detail: (t) => void details.push(t),
    now: () => Math.floor(Date.now() / 1000),
    distribute: async () => deliveredTo(to),
    distributeSelf: async () => deliveredTo(to),
    ...extra,
  });
  return { done, said, details, asked };
}

describe('machine admin rename: the result', () => {
  it('another machine, delivered: 3 lines (the rename and what it breaks, Signing..., the delivery)', async () => {
    const r = run();
    await r.done;
    expect(lines(r.said.join(''))).toEqual(['"laptop" -> "box" (the old name stops working)', 'Signing...', '  box   delivered']);
  });

  it('the uuid, the serials, the expiry and the list of what changes are facts for the log', async () => {
    const r = run();
    await r.done;
    const log = r.details.join('\n');
    expect(log).toMatch(/serial \d+ -> \d+/);
    expect(log).toMatch(/refer to the machine by its uuid/);
    expect(log).toMatch(/lines already written in the run log keep the old name/);
    expect(r.said.join('')).not.toMatch(/uuid|serial|registration|run log|relay|inbox/i);
  });

  it('this machine (the admin machine): 3 lines too, and the one fact that matters is its trust being renewed', async () => {
    const r = run({ reference: 'desktop', distributeSelf: async () => deliveredTo('laptop') }, 'main');
    await r.done;
    expect(lines(r.said.join(''))).toEqual(['"desktop" -> "main" (this machine: its trust is renewed on every peer, no expiry)', 'Signing...', '  laptop   delivered']);
  });

  it('a name that is changed on the way is said in one short line', async () => {
    const r = run({}, 'Mac-M2');
    await r.done;
    expect(r.said.join('')).toContain('[info] using the name "mac-m2" (typed: "Mac-M2")\n');
  });

  it('a wrong passphrase is asked again, then the rename is signed', async () => {
    const typed = ['nope', passphrase];
    const r = run({ prompt: async () => typed.shift() as string });
    await r.done;
    expect(r.said.join('')).toContain('Wrong passphrase, try again (2 left)\nSigning...\n');
  });
});
