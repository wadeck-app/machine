import { recordPeerMode } from './peerModes.js';
import { readMachine } from './identity.js';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runBlock } from './adminBlock.js';
import type { DistributionReport } from './distribute.js';
import { provision, targetHoldingCache } from './testing.js';

// The words of `machine admin block`: what was decided, to whom, delivered or not. Fakes only: no relay, no daemon, no terminal.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '');

let root: string;
let a: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-blocktext-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  // The admin machine knows b reported mode admin (MACH-168 (b): an unknown mode is a warning, which these tests are not about).
  recordPeerMode(a, readMachine(b).uuid, 'admin', 1);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const delivered = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid: 'x', toName: 'laptop', kind: 'policy', outcome: 'installed', ms: 5 }] });
const offline = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, offline: [{ toUuid: 'x', toName: 'laptop', kind: 'policy', cause: 'refused' }] });

function run(extra: Partial<Parameters<typeof runBlock>[1]> = {}, report: DistributionReport = delivered()) {
  const said: string[] = [];
  const details: string[] = [];
  const events: string[] = [];
  const done = runBlock(a, {
    reference: 'laptop',
    mode: 'block',
    command: 'rm -rf',
    shell: SHELL,
    prompt: async () => passphrase,
    ask: async () => 'y',
    say: (t) => void said.push(t),
    detail: (t) => void details.push(t),
    now: () => Math.floor(Date.now() / 1000),
    distribute: async () => (events.push('distribute'), report),
    withSession: targetHoldingCache(a, readMachine(join(root, 'b')).uuid).runner,
    ...extra,
  });
  return { done, said, details, events };
}

describe('machine admin block: the result', () => {
  it('one machine, delivered: 3 lines (the block, Signing..., the delivery), nothing else', async () => {
    const r = run();
    await r.done;
    const all = lines(r.said.join(''));
    expect(all).toHaveLength(3);
    expect(all[0]).toMatch(new RegExp(`^\\+ block ${SHELL}  "rm -rf"`));
    expect(all.slice(1)).toEqual(['Signing...', '  laptop   delivered']);
  });

  it('no explanation, no relay talk, no size line on the screen; the facts are in the log', async () => {
    const r = run();
    await r.done;
    expect(r.said.join('')).not.toMatch(/relay|inbox|uuid|version \d|no entry of the allow lists|KiB|bytes/i);
    expect(r.details.join('\n')).toMatch(/version \d+ -> \d+/);
  });

  it('the machine is offline: the block is NOT in force is said in one line, after the one warning and one Fix', async () => {
    const r = run({}, offline());
    await r.done;
    const all = lines(r.said.join(''));
    expect(all[all.length - 1]).toBe('[warn] the block is NOT in force on "laptop" yet');
    expect(all.filter((l) => l.startsWith('Fix:'))).toHaveLength(1);
  });

  it('a block that overlaps an allowed entry still says so (that changes the decision)', async () => {
    const r = run({ command: 'echo listed' });
    await r.done;
    expect(r.said.join('')).toMatch(/\[warn\] this block refuses 1 entry that is allowed now/);
  });

  it('removing a block says it widens, once, before the passphrase', async () => {
    await run().done;
    const r = run({ mode: 'remove' });
    await r.done;
    expect(r.said.join('')).toMatch(/^- block /m);
    expect(r.said.join('').match(/\[warn\] this WIDENS/g)).toHaveLength(1);
  });

  it('a wrong passphrase is asked again, then the block is signed', async () => {
    const typed = ['nope', passphrase];
    const r = run({ prompt: async () => typed.shift() as string });
    await r.done;
    expect(r.said.join('')).toMatch(/Wrong passphrase, try again \(2 left\)\n[\s\S]*Signing\.\.\./);
  });
});
