import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runRevoke } from './adminRevoke.js';
import type { DistributionReport } from './distribute.js';
import { provision } from './testing.js';

// The words of `machine admin revoke` before the result block: the question, the passphrase tries, the feedback. Fakes only: no relay, no daemon, no terminal.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '');

let root: string;
let a: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-revoketext-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const empty = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 0 });

function run(extra: Partial<Parameters<typeof runRevoke>[1]> = {}) {
  const said: string[] = [];
  const details: string[] = [];
  const asked: string[] = [];
  const done = runRevoke(a, {
    reference: 'laptop',
    prompt: async () => passphrase,
    ask: async (l) => (asked.push(l), 'y'),
    say: (t) => void said.push(t),
    detail: (t) => void details.push(t),
    now: () => Math.floor(Date.now() / 1000),
    distribute: async () => empty(),
    ...extra,
  });
  return { done, said, details, asked };
}

describe('machine admin revoke: before the result', () => {
  it('one short question, then Signing...: no header block, no passphrase paragraph', async () => {
    const r = run();
    await r.done;
    expect(r.asked).toEqual(['Revoke laptop? [y/N] ']);
    expect(lines(r.said.join('')).slice(0, 2).map((l) => l.trim())).toEqual(['Signing...', 'laptop revoked.']);
    expect(r.said.join('')).not.toMatch(/Machine |Key |Serial |Admin passphrase to sign it/);
  });

  it('the uuid, the key id and the serial are facts for the log', async () => {
    const r = run();
    const result = await r.done;
    expect(r.details.join('\n')).toMatch(new RegExp(`revoke laptop: uuid ${result.uuid}, key [0-9a-f]+, serial ${result.serial}`));
  });

  it('a wrong passphrase is asked again, then the revocation is signed', async () => {
    const typed = ['nope', passphrase];
    const r = run({ prompt: async () => typed.shift() as string });
    await r.done;
    expect(r.said.join('')).toContain('Wrong passphrase, try again (2 left)\nSigning...\n');
  });

});
