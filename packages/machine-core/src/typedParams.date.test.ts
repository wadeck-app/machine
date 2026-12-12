import { describe, expect, it } from 'vitest';
import { canonicalType, checkValue, describeType, parseTypeSpec, sampleValues, TemplateError } from './typedParams.js';

const ok = (type: string, value: string, platform: 'windows' | 'posix' = 'posix'): boolean => checkValue(parseTypeSpec(type), value, platform).ok;

describe('date: exactly YYYY-MM-DD, year 2000..2099, real calendar', () => {
  it('parses without argument and takes none', () => {
    expect(canonicalType(parseTypeSpec('date'))).toBe('date');
    expect(() => parseTypeSpec('date(1)')).toThrow(/no argument/);
  });

  it.each(['2000-01-01', '2099-12-31', '2026-12-12', '2028-02-29', '2000-02-29', '2026-02-28', '2026-04-30', '2026-01-31'])('accepts %s', (v) => {
    expect(ok('date', v), v).toBe(true);
  });

  it.each([
    '2026-02-29', '2100-02-29', '2026-13-01', '2026-00-10', '2026-01-00', '2026-04-31', '2026-02-30', '2026-1-1', '2026-01-1', '26-01-01',
    '1999-12-31', '2100-01-01', '2026-12-12 ', ' 2026-12-12', '2026-12-12\n', '2026/12/12', '20261212', '2026-12-123', '+026-12-12', '2026-12-1x',
    '２０２６-12-12', '', '2026-12-12.', '2026-12-1２',
  ])('refuses %j', (v) => {
    expect(ok('date', v), JSON.stringify(v)).toBe(false);
  });

  it('describes itself and gives samples confirmed by the validator', () => {
    const spec = parseTypeSpec('date');
    expect(describeType(spec)).toMatch(/YYYY-MM-DD/);
    const s = sampleValues(spec, 'posix');
    expect(s.accepted.length).toBeGreaterThan(0);
    expect(s.refused.length).toBeGreaterThan(0);
  });

  it('is a TemplateError when misused', () => {
    expect(() => parseTypeSpec('date(x)')).toThrow(TemplateError);
  });
});

describe('name(slash,depth=N): segments joined by single slashes', () => {
  it('parses and canonicalises', () => {
    expect(canonicalType(parseTypeSpec('name(slash,depth=2)'))).toBe('name(max=64,slash,depth=2)');
    expect(canonicalType(parseTypeSpec('name(depth=3,max=32,slash,dot)'))).toBe('name(max=32,dot,slash,depth=3)');
    expect(canonicalType(parseTypeSpec('name(dot)'))).toBe('name(max=64,dot)');
  });

  it.each([
    ['name(slash)', 'depth'],
    ['name(depth=2)', 'slash'],
    ['name(slash,depth=0)', 'depth'],
    ['name(slash,depth=4)', 'depth'],
    ['name(slash,depth=x)', 'depth'],
    ['name(slash,depth=02)', 'depth'],
    ['name(slash,slash,depth=2)', 'twice'],
    ['name(slash,depth=2,depth=2)', 'twice'],
  ])('refuses %s (%s)', (type, word) => {
    expect(() => parseTypeSpec(type)).toThrow(new RegExp(word));
  });

  it.each(['a', 'a/b', 'a/b/c'.slice(0, 3), 'x_1/y-2', '0/1', '_a/_b'])('accepts %s at depth 2', (v) => {
    expect(ok('name(slash,depth=2)', v), v).toBe(true);
  });

  it.each([
    'a/b/c', '/a', 'a/', 'a//b', '//', '/', '..', '.', 'a/..', '../a', 'a/./b', '.hidden', 'a/.hidden', '-x', 'a/-x', 'a..b', 'a%2e', 'a%2fb', 'a\\b', 'a b',
    'a/b ', 'a.b', 'a/b.c', '', 'a/', 'é/a',
  ])('refuses %j at depth 2', (v) => {
    expect(ok('name(slash,depth=2)', v), JSON.stringify(v)).toBe(false);
  });

  it('with dot, segments keep inner single dots and never a leading dot', () => {
    expect(ok('name(slash,depth=2,dot)', 'a.b/c.d')).toBe(true);
    for (const v of ['.a/b', 'a/.b', 'a../b', 'a/b..c', 'a./b', 'a/.', '../x']) expect(ok('name(slash,depth=2,dot)', v), v).toBe(false);
  });

  it('max counts the whole value, slashes included', () => {
    expect(ok('name(slash,depth=2,max=5)', 'ab/cd')).toBe(true);
    expect(ok('name(slash,depth=2,max=5)', 'ab/cde')).toBe(false);
  });

  it('a plain name never holds a slash', () => {
    expect(ok('name', 'a/b')).toBe(false);
    expect(ok('name(dot)', 'a/b')).toBe(false);
  });

  it('a plain name never starts with a dot (D-path-no-leading-dot)', () => {
    expect(ok('name(dot)', '.hidden')).toBe(false);
    expect(ok('name(dot)', '..')).toBe(false);
  });

  it('windows target: every segment refuses a reserved device name', () => {
    expect(ok('name(slash,depth=2)', 'a/nul', 'windows')).toBe(false);
    expect(ok('name(slash,depth=2)', 'con/a', 'windows')).toBe(false);
    expect(ok('name(slash,depth=2)', 'a/nul', 'posix')).toBe(true);
  });

  it('describes the depth', () => {
    expect(describeType(parseTypeSpec('name(slash,depth=2)'))).toMatch(/2 segments/);
  });
});
