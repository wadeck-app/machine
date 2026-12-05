import { declarationFlags as coreFlags, type InputDeclaration } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { declarationFlags } from './inputFlags.js';

describe('declarationFlags (browser twin of machine-core)', () => {
  const cases: InputDeclaration[] = [
    { format: 'json', maxBytes: 65536, chars: ['json', 'utf8-text'] },
    { format: 'text', maxBytes: 16384, chars: ['letters', 'digits', 'slash', 'plus', 'equal'] },
    { format: 'text', maxBytes: 1500, chars: ['letters'] },
  ];
  it.each(cases)('gives the text of machine-core for %j', (d) => {
    expect(declarationFlags(d)).toBe(coreFlags(d));
  });
});
