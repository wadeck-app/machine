import { describe, expect, it } from 'vitest';
import { getErrorMessage } from './errors.js';

describe('getErrorMessage', () => {
  it('returns the message of an Error and of its subclasses', () => {
    expect(getErrorMessage(new Error('boom'))).toBe('boom');
    expect(getErrorMessage(new RangeError('out of range'))).toBe('out of range');
  });

  it('stringifies what is not an Error', () => {
    expect(getErrorMessage('plain text')).toBe('plain text');
    expect(getErrorMessage(42)).toBe('42');
    expect(getErrorMessage(undefined)).toBe('undefined');
  });
});
