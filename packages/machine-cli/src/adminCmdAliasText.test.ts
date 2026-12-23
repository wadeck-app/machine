import { recordPeerMode } from './peerModes.js';
import { readMachine } from './identity.js';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCmdAlias } from './adminCmdAlias.js';
import type { DistributionReport } from './distribute.js';
import { provision, targetHoldingCache } from './testing.js';

// The words of `machine admin cmd-alias`: what was decided, to whom, delivered or not. Fakes only: no relay, no daemon, no terminal.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '');

let root: string;
let a: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-aliastext-'));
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

function run(extra: Partial<Parameters<typeof runCmdAlias>[1]> = {}) {
  const said: string[] = [];
  const details: string[] = [];
  const done = runCmdAlias(a, {
    reference: 'laptop',
    mode: 'set',
    name: 'say',
    text: 'echo hello world',
    prompt: async () => passphrase,
    ask: async () => 'y',
    say: (t) => void said.push(t),
    detail: (t) => void details.push(t),
    now: () => Math.floor(Date.now() / 1000),
    distribute: async () => delivered(),
    withSession: targetHoldingCache(a, readMachine(join(root, 'b')).uuid).runner,
    ...extra,
  });
  return { done, said, details };
}

describe('machine admin cmd-alias: the result', () => {
  it('a new alias, one machine, delivered: 3 lines (the alias, Signing..., the delivery)', async () => {
    const r = run();
    await r.done;
    expect(lines(r.said.join(''))).toEqual(['+ <@say> = echo hello world', 'Signing...', '  laptop   delivered']);
  });

  it('the size, the version, the validity and the rollout note are facts for the log', async () => {
    const r = run();
    await r.done;
    expect(r.details.join('\n')).toMatch(/version \d+ -> \d+/);
    expect(r.said.join('')).not.toMatch(/relay|inbox|uuid|version \d|KiB|may be applied|widens|build that knows/i);
  });

  it('a removal is one line too', async () => {
    await run().done;
    const r = run({ mode: 'remove', text: undefined as never });
    await r.done;
    expect(lines(r.said.join(''))).toEqual(['- <@say> (was: echo hello world)', 'Signing...', '  laptop   delivered']);
  });

  it('a wrong passphrase is asked again, then the alias is signed', async () => {
    const typed = ['nope', passphrase];
    const r = run({ prompt: async () => typed.shift() as string });
    await r.done;
    expect(r.said.join('')).toMatch(/Wrong passphrase, try again \(2 left\)\n[\s\S]*Signing\.\.\./);
  });
});
