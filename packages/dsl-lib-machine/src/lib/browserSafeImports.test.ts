import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The page runs in a browser: the barrel of machine-core imports node:crypto and node:net, so a runtime import of it breaks the bundle of the dsl-lib (`app-core-cli dev` fails with
// "Could not resolve node:crypto"). A runtime file of this package imports from machine-core only TYPES, or one pure file by its path (`@wadeck-app/machine-core/src/<file>.js`, which
// imports nothing from node).

const SRC = join(__dirname, '..');
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const runtime = walk(SRC).filter((f) => /\.tsx?$/.test(f) && !/\.(test|stories|testUtil)\.tsx?$/.test(f));

/** An `import { ... } from '@wadeck-app/machine-core'` that brings at least one VALUE (a name without `type`). */
function importsValueFromBarrel(text: string): boolean {
  for (const m of text.matchAll(/^import\s+(type\s+)?\{([^}]*)\}\s+from\s+'@wadeck-app\/machine-core';/gm)) {
    if (m[1] !== undefined) {
      continue;
    }
    if ((m[2] as string).split(',').some((n) => n.trim() !== '' && !/^type\s/.test(n.trim()))) {
      return true;
    }
  }
  return false;
}

describe('browser-safe imports of machine-core', () => {
  it('no runtime file imports a value from the barrel of machine-core', () => {
    expect(runtime.filter((f) => importsValueFromBarrel(readFileSync(f, 'utf8'))).map((f) => f.slice(SRC.length))).toEqual([]);
  });

  it('the check itself sees a value import and ignores a type import', () => {
    expect(importsValueFromBarrel("import { lifeWord } from '@wadeck-app/machine-core';")).toBe(true);
    expect(importsValueFromBarrel("import { type A, b } from '@wadeck-app/machine-core';")).toBe(true);
    expect(importsValueFromBarrel("import type { A } from '@wadeck-app/machine-core';")).toBe(false);
    expect(importsValueFromBarrel("import { type A, type B } from '@wadeck-app/machine-core';")).toBe(false);
    expect(importsValueFromBarrel("import { lifeWord } from '@wadeck-app/machine-core/src/lifeStatus.js';")).toBe(false);
  });

  it('the pure files imported by path import nothing from node, nor do the files they import', () => {
    const core = join(SRC, '..', '..', 'machine-core', 'src');
    const paths = new Set(runtime.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/'@wadeck-app\/machine-core\/src\/([A-Za-z]+)\.js'/g)].map((m) => m[1] as string)));
    expect(paths.size).toBeGreaterThan(0);
    // A Set grows while it is iterated: what a file imports (types aside, erased at build) is checked too.
    for (const name of paths) {
      const text = readFileSync(join(core, `${name}.ts`), 'utf8');
      expect(text, name).not.toMatch(/from 'node:/);
      for (const m of text.matchAll(/^(?:import|export)\s+(?!type\s)[^;']*?from '\.\/([A-Za-z]+)\.js'/gm)) {
        paths.add(m[1] as string);
      }
    }
  });
});
