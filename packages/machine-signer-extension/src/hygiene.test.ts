import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const files = [...readdirSync(here), ...readdirSync(join(here, 'glue')).map(f => `glue/${f}`)].filter(f => /\.(ts|html)$/.test(f) && !f.endsWith('.test.ts'));
const strip = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('the extension sources follow the hard rules', () => {
  it('finds the sources (the scan is not vacuous)', () => {
    expect(files).toEqual(expect.arrayContaining(['signerCore.ts', 'popupView.ts', 'glue/sw.ts', 'glue/offscreen.ts', 'glue/popup.ts', 'glue/popup.html']));
  });

  it.each(files)('%s: no log, no markup injection, no dynamic code, no storage of a secret, no remote code', file => {
    const text = strip(readFileSync(join(here, file), 'utf8'));
    // Hard rule 8: a passphrase or a key never reaches a log or an error text.
    // Only the two glue files that show a failure of the toolbar icon may `console.error`, with a fixed text and the cause of the chrome API call (never a value
    // typed by the human: they handle none).
    const mayReport = file === 'glue/sw.ts' || file === 'glue/offscreen.ts';
    expect(mayReport ? text.replace(/console\.error\(`machine signer: [^`]*`\)/g, '') : text).not.toMatch(/\bconsole\./);
    expect(text).not.toMatch(/\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write/);
    expect(text).not.toMatch(/\beval\s*\(|new Function\s*\(/);
    expect(text).not.toMatch(/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/);
    expect(text).not.toMatch(/<script[^>]+src=["']https?:/);
    // The unlocked key and the passphrase are never put in a structured clone to storage: only `StoredState` is saved.
    expect(text).not.toMatch(/exportKey|wrapKey/);
  });

  it('the stored state has no passphrase field and no key material field', () => {
    const text = readFileSync(join(here, 'storedState.ts'), 'utf8');
    const fields = /const FIELDS = \[(.*?)\]/s.exec(text)?.[1] ?? '';
    expect(fields).not.toMatch(/passphrase|privateKey|secret/i);
  });
});
