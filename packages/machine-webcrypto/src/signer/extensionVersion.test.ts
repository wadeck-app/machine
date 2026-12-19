import { describe, expect, it } from 'vitest';
import { formatExtensionVersion, manifestVersionOf, parseExtensionVersion } from './extensionVersion.js';

// The version of the signer extension: CalVer like the repo's own builds (`2026.12.19-415-06297457`: date, counter, short hash), and the Chrome manifest
// `version` (1 to 4 integers, each 0..65535) derived from it.

describe('extension version', () => {
  it('formats date, counter and hash like the CalVer of the repo builds', () => {
    expect(formatExtensionVersion({ date: '2026-12-19', count: 415, hash: '06297457' })).toBe('2026.12.19-415-06297457');
  });

  it('parses what it formats', () => {
    expect(parseExtensionVersion('2026.12.19-415-06297457')).toEqual({ date: '2026.12.19', count: 415, hash: '06297457' });
  });

  it.each(['', '0.1.0', 'fake-1', '2026.12.19', '2026.12.19-415', '2026.13.19-1-abcd1234', '2026.12.19-1-XYZ', 'v2026.12.19-1-abcd1234'])('does not parse %j', (text) => {
    expect(parseExtensionVersion(text)).toBeNull();
  });

  it('derives the manifest version: year, month+day, counter (valid and monotonic)', () => {
    expect(manifestVersionOf('2026.12.19-415-06297457')).toBe('2026.1219.415');
    expect(manifestVersionOf('2026.01.05-7-06297457')).toBe('2026.105.7');
  });

  it('refuses a counter Chrome cannot take, naming the limit', () => {
    expect(() => manifestVersionOf('2026.12.19-70000-06297457')).toThrow(/65535/);
  });

  it('refuses a text that is not an extension version, naming the expected shape', () => {
    expect(() => manifestVersionOf('0.1.0')).toThrow(/2026\.12\.19-415-06297457/);
    expect(() => formatExtensionVersion({ date: '19/12/2026', count: 1, hash: 'abcd1234' })).toThrow(/YYYY-MM-DD/);
  });
});
