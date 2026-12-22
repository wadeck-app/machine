import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDistribute } from './adminDistribute.js';
import { provision } from './testing.js';

// The words of `machine admin distribute` before the result: no passphrase paragraph, the tries, the feedback. Machines are files in a temp folder: no relay, no daemon, no terminal.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';

let root: string;
let a: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-disttext-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(over: Partial<Parameters<typeof runDistribute>[1]> = {}) {
  const said: string[] = [];
  const done = runDistribute(a, { reference: 'laptop', prompt: async () => passphrase, say: (t) => void said.push(t), now: () => Math.floor(Date.now() / 1000), ...over });
  return { done, said };
}

describe('machine admin distribute: before the result', () => {
  it('a machine: Signing... and nothing else, no passphrase paragraph', async () => {
    const r = run();
    await r.done;
    expect(r.said.join('')).toBe('Signing...\n');
  });

  it('a wrong passphrase is asked again, then the documents are signed', async () => {
    const typed = ['nope', passphrase];
    const r = run({ prompt: async () => typed.shift() as string });
    await r.done;
    expect(r.said.join('')).toBe('Wrong passphrase, try again (2 left)\nSigning...\n');
  });

  it('the admin machine itself: one line, the fix in it', async () => {
    const r = await run({ reference: 'desktop' }).done;
    expect(r.formatted.out).toBe('this is the admin machine itself: nothing to send (the others learn about it with `machine admin approve`)\n');
  });
});
