import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli } from './testing.js';

// `machine init`, text for text (B5): the identity is the result, the uuid is a fact for the log, the name note is ONE short line. Nothing here touches a network or a daemon.

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-inittext-'));
  dir = join(root, 'a');
  mkdirSync(dir);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const NEXT = '\n  Next:\n    machine setup <relay>   on the first machine of the network\n    machine join <relay>    on the others\n';

describe('machine init: exact text', () => {
  it('a name taken from the computer name: the result and the Next block on stdout (5 lines), one short info line on stderr', async () => {
    const r = await cli(dir, ['init'], undefined, { hostname: () => 'Midgard2.local' });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toBe(`[ok] initialized "midgard2"\n${NEXT}`);
    expect(r.out.split('\n').length - 1).toBeLessThanOrEqual(5);
    expect(r.err).toBe('[info] name "midgard2" taken from the computer name "Midgard2.local"; --name changes it\n');
  });

  it('a typed name that was normalised says what it became, in one line', async () => {
    const r = await cli(dir, ['init', '--name', 'Desktop One']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toBe(`[ok] initialized "desktop-one"\n${NEXT}`);
    expect(r.err).toBe('[info] using the name "desktop-one" (typed: "Desktop One"; lowercase letters, digits and hyphens)\n');
  });

  it('a name typed as it should be says nothing on stderr', async () => {
    const r = await cli(dir, ['init', '--name', 'desktop']);
    expect(r.out).toBe(`[ok] initialized "desktop"\n${NEXT}`);
    expect(r.err).toBe('');
  });

  it('the uuid is a fact of the log: --verbose shows it, --json still carries it', async () => {
    const verbose = await cli(dir, ['init', '--name', 'desktop', '--verbose']);
    expect(verbose.err).toMatch(/\[detail\] init: uuid [0-9a-f-]{36}\n/);
    const other = join(root, 'b');
    mkdirSync(other);
    const json = await cli(other, ['init', '--name', 'desktop', '--json']);
    expect(Object.keys(JSON.parse(json.out)).sort()).toEqual(['name', 'uuid']);
    expect(json.err).toBe('');
  });
});
