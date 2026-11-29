import { describe, expect, it } from 'vitest';
import { aliasesCellText } from './aliasCell.js';

// The Aliases cell: every alias is a network alias (admin-signed) and is plain (local aliases were removed, 2026-11-29).

describe('aliasesCellText', () => {
  it('aliases are plain, in the order given', () => {
    expect(aliasesCellText(['box', 'work'])).toBe('box, work');
  });
  it('no alias: empty', () => {
    expect(aliasesCellText([])).toBe('');
  });
});
