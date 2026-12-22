import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli, cliRaw, ok } from './testing.js';

// `machine peer import` and the `[info]` lines of cliNetwork.ts, text for text (B5). No network, no daemon.

let root: string;
let a: string;
let b: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-peerimport-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('machine peer import', () => {
  it('says whom this machine trusts on one short line; the uuid is a fact of the log', async () => {
    await ok(a, ['init', '--name', 'desktop']);
    await ok(b, ['init', '--name', 'laptop']);
    const init = await ok(a, ['admin', 'init', '--generate']);
    const passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
    await ok(b, ['peer', 'info', '--out', join(root, 'b-info.json')]);
    await ok(a, ['admin', 'register', join(root, 'b-info.json'), '--out', join(root, 'for-a.json')], async () => passphrase);
    const r = await cliRaw(a, ['peer', 'import', join(root, 'for-a.json'), '--verbose']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toBe('[ok] this machine now trusts "laptop"\n');
    expect(r.err).toMatch(/^\[detail\] peer import: laptop is [0-9a-f-]{36}\n$/);
  });

  it('an unknown bundle file is one cause with its fix', async () => {
    const r = await cli(a, ['peer', 'import', join(root, 'missing.json')]);
    expect(r.code).toBe(1);
    expect(r.err.split('\n').filter((l) => l.startsWith('[fail]')).length).toBe(1);
  });
});
