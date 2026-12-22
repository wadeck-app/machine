import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAliasAdmin } from './adminAlias.js';
import type { DistributionReport } from './distribute.js';
import { provision } from './testing.js';

// The words of `machine admin alias` (network aliases of machines): what was decided, to whom, delivered or not. Fakes only: no relay, no daemon, no terminal.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '');

let root: string;
let a: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-aliasadmintext-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const delivered = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid: 'x', toName: 'laptop', kind: 'aliases', outcome: 'installed', ms: 5 }] });

function run(options: Record<string, unknown>) {
  // The action decides the shape of the options: the test builds them loosely.
  const said: string[] = [];
  const details: string[] = [];
  const done = runAliasAdmin(a, {
    prompt: async () => passphrase,
    ask: async () => 'y',
    say: (t: string) => void said.push(t),
    detail: (t: string) => void details.push(t),
    now: () => Math.floor(Date.now() / 1000),
    distribute: async () => delivered(),
    ...options,
  } as unknown as Parameters<typeof runAliasAdmin>[1]);
  return { done, said, details };
}

describe('machine admin alias: the result', () => {
  it('set, delivered: 3 lines (the alias, Signing..., the delivery)', async () => {
    const r = run({ action: 'set', alias: 'lap', reference: 'laptop' });
    await r.done;
    expect(lines(r.said.join(''))).toEqual(['+ alias lap -> laptop', 'Signing...', '  laptop   delivered']);
  });

  it('the uuid and the count are facts for the log', async () => {
    const r = run({ action: 'set', alias: 'lap', reference: 'laptop' });
    await r.done;
    expect(r.details.join('\n')).toMatch(/lap -> laptop \([0-9a-f-]{36}\); 1 network alias/);
    expect(r.said.join('')).not.toMatch(/uuid|sealed|serial|relay/i);
  });

  it('rm: one line, then the same', async () => {
    await run({ action: 'set', alias: 'lap', reference: 'laptop' }).done;
    const r = run({ action: 'rm', alias: 'lap' });
    await r.done;
    expect(lines(r.said.join(''))).toEqual(['- alias lap -> laptop', 'Signing...', '  laptop   delivered']);
  });

  it('send again: says nothing is signed again, then the same lines', async () => {
    await run({ action: 'set', alias: 'lap', reference: 'laptop' }).done;
    const r = run({ action: 'send' });
    await r.done;
    expect(lines(r.said.join(''))).toEqual(['Sending the network aliases again (nothing is signed again)', 'Signing...', '  laptop   delivered']);
  });

  it('a wrong passphrase is asked again, then the alias is signed', async () => {
    const typed = ['nope', passphrase];
    const r = run({ action: 'set', alias: 'lap', reference: 'laptop', prompt: async () => typed.shift() as string });
    await r.done;
    expect(r.said.join('')).toContain('Wrong passphrase, try again (2 left)\nSigning...\n');
  });
});
