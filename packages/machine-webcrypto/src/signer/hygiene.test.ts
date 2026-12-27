import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const sources = readdirSync(here).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'));

describe('the signer folder is pure: no browser extension API, no DOM, no Node', () => {
  it('finds the sources (the scan is not vacuous)', () => {
    expect(sources).toEqual(expect.arrayContaining(['domains.ts', 'messages.ts', 'summary.ts', 'decide.ts', 'prepare.ts', 'index.ts']));
  });

  it.each(sources)('%s', file => {
    // Comments may name the things the code must not use.
    const text = readFileSync(join(here, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(text).not.toMatch(/['"]node:/);
    expect(text).not.toMatch(/\bchrome\./);
    expect(text).not.toMatch(/\bbrowser\./);
    expect(text).not.toMatch(/\b(?:window|document|localStorage|sessionStorage|indexedDB)\b\s*[.[]/);
    expect(text).not.toMatch(/\bBuffer\b/);
    expect(text).not.toMatch(/\bprocess\./);
    expect(text).not.toMatch(/\bconsole\./);
    expect(text).not.toMatch(/\bDate\.now\(|new Date\(\)/);
    for (const line of text.split('\n')) {
      const m = /^\s*(?:import|export)\b.*\bfrom\s+['"]([^'"]+)['"]/.exec(line);
      if (!m) {
        continue;
      }
      const spec = m[1] as string;
      if (spec.startsWith('./') || spec.startsWith('../')) {
        continue;
      }
      // A pure machine-core file by its path: its purity (and its closure) is checked in ../hygiene.test.ts.
      if (/^@wadeck-app\/machine-core\/src\/[A-Za-z]+\.js$/.test(spec)) {
        continue;
      }
      expect(line, `${file}: a package import must be a type import`).toMatch(/^\s*(?:import|export) type\b/);
      expect(spec).toBe('@wadeck-app/machine-core');
    }
  });
});
