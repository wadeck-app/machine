import { describe, expect, it } from 'vitest';
import { classifyExtensionVersion as classifyRaw } from './extensionVersionCheck.js';

// The page compares the version the extension reports with the one the machine module expects: ok, outdated, newer, unknown (not checkable).

const V = '2026.12.19-415-06297457';
// Protocols reported by an up to date build; a test passes its own (or undefined) to check the capability.
const classifyExtensionVersion = (actual: string | undefined, expected: string | undefined, ...rest: [protocols?: number[] | undefined]) => classifyRaw(actual, expected, rest.length > 0 ? rest[0] : [1, 2]);

describe('classifyExtensionVersion', () => {
  it('the same version is ok', () => {
    expect(classifyExtensionVersion(V, V)).toMatchObject({ kind: 'ok' });
  });

  it('an older counter is outdated, naming both versions', () => {
    const c = classifyExtensionVersion('2026.12.19-414-aaaaaaaa', V);
    expect(c).toMatchObject({ kind: 'outdated', actual: '2026.12.19-414-aaaaaaaa', expected: V });
    expect(c.detail).toContain('2026.12.19-414-aaaaaaaa');
    expect(c.detail).toContain(V);
  });

  it('an older date is outdated even with a bigger counter (the date leads)', () => {
    expect(classifyExtensionVersion('2026.12.01-900-aaaaaaaa', V).kind).toBe('outdated');
  });

  it('a newer one is newer, not an alarm', () => {
    expect(classifyExtensionVersion('2026.12.20-1-aaaaaaaa', V).kind).toBe('newer');
    expect(classifyExtensionVersion('2026.12.19-416-aaaaaaaa', V).kind).toBe('newer');
  });

  it('the same date and counter with other sources (an uncommitted edit) is outdated: rebuild', () => {
    const c = classifyExtensionVersion('2026.12.19-415-aaaaaaaa', V);
    expect(c.kind).toBe('outdated');
    expect(c.detail).toMatch(/different sources|uncommitted/i);
  });

  it('a build that reports no version is outdated, with that reason', () => {
    for (const none of [undefined, '']) {
      const c = classifyExtensionVersion(none, V);
      expect(c.kind).toBe('outdated');
      expect(c.detail).toMatch(/does not report its version/);
    }
  });

  it('a version that is not a dated one (an old build, 0.1.0) is outdated, quoting it', () => {
    const c = classifyExtensionVersion('0.1.0', V);
    expect(c.kind).toBe('outdated');
    expect(c.detail).toContain('0.1.0');
  });

  it('a dated build that does not report sign-many (protocol 2) is outdated even when no version is expected, naming the missing capability', () => {
    for (const protocols of [undefined, [1]]) {
      const c = classifyExtensionVersion(V, undefined, protocols);
      expect(c.kind).toBe('outdated');
      expect(c.detail).toMatch(/sign-many \(protocol 2\)/);
      expect(c.detail).toContain(V);
    }
    expect(classifyExtensionVersion(V, V, [1]).kind).toBe('outdated');
    expect(classifyExtensionVersion(V, V, [1, 2]).kind).toBe('ok');
    expect(classifyExtensionVersion(V, undefined, [1, 2]).kind).toBe('unknown');
  });

  it('without an expected version the page cannot tell: unknown, never outdated by guess', () => {
    expect(classifyExtensionVersion(V, undefined).kind).toBe('unknown');
    expect(classifyExtensionVersion(V, 'garbage').kind).toBe('unknown');
  });

  it('a build with no version is still outdated when the expected one is not known (it is the extension that is old)', () => {
    expect(classifyExtensionVersion(undefined, undefined).kind).toBe('outdated');
  });
});
