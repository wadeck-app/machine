import { describe, expect, it } from 'vitest';
import { isRecord, parseJsonObject } from './isRecord.js';

describe('isRecord', () => {
  it('accepts plain objects', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
  });
  it('rejects null, arrays and primitives', () => {
    for (const v of [null, undefined, [], [1], 'x', 1, true]) {
      expect(isRecord(v)).toBe(false);
    }
  });
});

describe('parseJsonObject', () => {
  it('returns the object of a JSON text', () => {
    expect(parseJsonObject('{"a":1}', 'the file')).toEqual({ a: 1 });
  });
  it('names what was parsed when the text is not an object', () => {
    expect(() => parseJsonObject('[1]', 'the file')).toThrow(/the file is not a JSON object/);
    expect(() => parseJsonObject('null', 'the file')).toThrow(/the file is not a JSON object/);
  });
  it('lets a syntax error through', () => {
    expect(() => parseJsonObject('{', 'the file')).toThrow(SyntaxError);
  });
});
