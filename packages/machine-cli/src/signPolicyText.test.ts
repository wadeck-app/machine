import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signPolicyFile } from './admin.js';
import { readMachine } from './identity.js';
import { cliRaw, provision } from './testing.js';

// The words of `machine admin sign-policy`: the summary of what is signed, a wrong passphrase asked again, Signing..., and a one-line result. Machines are files in a temp folder.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';

let root: string;
let a: string;
let passphrase: string;
let draft: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-signpolicy-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  draft = join(root, 'draft2.json');
  writeFileSync(draft, JSON.stringify({ v: 1, target: readMachine(b).uuid, version: 2, baseVersion: 1, defaults: [{ shell: SHELL, command: 'echo listed' }], peers: {} }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('signPolicyFile', () => {
  it('a wrong passphrase is asked again, then Signing... (the lines go to the injected say)', async () => {
    const typed = ['nope', passphrase];
    const said: string[] = [];
    const r = await signPolicyFile(a, draft, { now: 1_800_000_000, prompt: async () => typed.shift() as string, say: (l) => void said.push(l) });
    expect(said).toEqual(['Wrong passphrase, try again (2 left)', 'Signing...']);
    expect(r.signed.body.version).toBe(2);
  });
});

describe('machine admin sign-policy', () => {
  it('--no-distribute: one info line with the way to send it, no long explanation', async () => {
    const out = join(root, 'signed.json');
    const r = await cliRaw(a, ['admin', 'sign-policy', draft, '--no-distribute', '--out', out], async () => passphrase);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toContain(`[ok] signed policy written to ${out}\n[info] not sent (--no-distribute): run \`machine admin distribute --policy ${out}\` to send it\n`);
    expect(r.err).toContain('Signing...\n');
    expect(r.err).not.toMatch(/does not know it yet|machine policy install/);
  });

  it('three wrong passphrases: [fail] with the fix, exit 1, nothing written', async () => {
    const out = join(root, 'signed.json');
    const r = await cliRaw(a, ['admin', 'sign-policy', draft, '--no-distribute', '--out', out], async () => 'nope');
    expect(r.code).toBe(1);
    expect(r.err).toContain('Wrong passphrase, try again (2 left)\nWrong passphrase, try again (1 left)\n');
    expect(r.err).toContain('[fail] wrong passphrase: nothing was signed or sent\nFix: run the command again and type the right passphrase\n');
  });
});
