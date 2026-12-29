import type { InputDeclaration } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { buildAllowEntry, inputSummary } from './allowText.js';

const strict: InputDeclaration = { format: 'json', maxBytes: 65536, chars: ['letters', 'json'], fields: [{ key: 'id', type: { kind: 'uuid' } }] };

describe('the field list of a declaration in the admin CLI', () => {
  it('is signed with the entry', () => {
    expect(buildAllowEntry('tool put', 'sh', {}, 1_800_000_000, strict).input).toEqual(strict);
  });

  it('is shown before the passphrase, without saying the fields are unchecked', () => {
    const text = inputSummary(strict, []).join('\n');
    expect(text).toContain('only the fields: id: uuid');
    expect(text).not.toContain("the command's to validate.");
  });
});
