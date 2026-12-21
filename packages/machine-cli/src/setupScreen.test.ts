import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliRaw } from './testing.js';

// `machine setup` with no relay: no network at all (no socket, no daemon). The step headers and the absence of any allow list question, text for text.

let root: string;
let a: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-setup-screen-'));
  a = join(root, 'a');
  mkdirSync(a);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('machine setup (relay-free): exact steps', () => {
  it('three steps, nothing asked, no Allow list step', async () => {
    const r = await cliRaw(a, ['setup', '--generate', '--name', 'desktop'], async () => {
      throw new Error('no hidden prompt');
    }, { ask: async (l) => { throw new Error(`nothing must be asked, got: ${l}`); } });
    expect(r.code, r.err).toBe(0);
    expect(r.out.split('\n').filter((l) => /^ {2}Step \d+\/\d+ {3}/.test(l)).map((l) => l.trim())).toEqual(['Step 1/3   Identity', 'Step 2/3   Admin passphrase', 'Step 3/3   Summary and next steps']);
    expect(r.out + r.err).not.toMatch(/Allow list|is managed by|Choice/);
  });
});
