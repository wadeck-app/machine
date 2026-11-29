import { describe, expect, it } from 'vitest';
import { aliasesCellText } from './aliasCell.js';

// The Aliases cell (UX review 7): every alias is a network alias and is plain; a local alias that exists on this machine only is the exception and says so.

describe('aliasesCellText', () => {
  it('network aliases are plain', () => {
    expect(aliasesCellText(['box', 'work'], ['box', 'work'])).toBe('box, work');
  });
  it('a local alias that is not a network alias is marked as this machine only', () => {
    expect(aliasesCellText(['tc', 'work'], ['work'])).toBe('tc (this machine only), work');
    expect(aliasesCellText(['g'], [])).toBe('g (this machine only)');
  });
  it('an older daemon does not say which aliases are network ones: the origin is unknown, the labels stay plain', () => {
    expect(aliasesCellText(['tc', 'work'], undefined)).toBe('tc, work');
  });
  it('no alias: empty', () => {
    expect(aliasesCellText([], [])).toBe('');
  });
});
