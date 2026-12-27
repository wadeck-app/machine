import { describe, expect, it } from 'vitest';
import { ALIAS_MAX_COUNT, ALIAS_MAX_USES, aliasTableProblem, aliasTextProblem, expandAliases, hasAliasMarker, type CommandAlias } from './commandAlias.js';

// command-aliases.md sections 2 and 3: the one pure expansion (no I/O). Every row of the grammar table.

const FLOW = '/home/me/.nvm/bin/node /home/me/.nvm/bin/flow';
const table: CommandAlias[] = [
  { name: 'flow', text: FLOW },
  { name: 'sbx', text: '/usr/bin/sbx' },
];

const ok = (text: string, t: readonly CommandAlias[] = table) => {
  const r = expandAliases(text, t);
  if (!r.ok) {
    throw new Error(`expected ok, got ${r.rule}`);
  }
  return r;
};
const refused = (text: string, t: readonly CommandAlias[] = table) => {
  const r = expandAliases(text, t);
  if (r.ok) {
    throw new Error(`expected a refusal, got ${r.text}`);
  }
  return r;
};

describe('expandAliases', () => {
  it('replaces a whole token at the first, a middle and the last position', () => {
    expect(ok('<@sbx> list').text).toBe('/usr/bin/sbx list');
    expect(ok('run <@sbx> now').text).toBe('run /usr/bin/sbx now');
    expect(ok('run now <@sbx>').text).toBe('run now /usr/bin/sbx');
    expect(ok('<@flow> show x').text).toBe(`${FLOW} show x`);
  });

  it('lists the names it used, in order, once per use', () => {
    expect(ok('<@sbx> <@flow> <@sbx>').uses).toEqual(['sbx', 'flow', 'sbx']);
  });

  it('leaves a text without alias byte for byte (also a lone < or >)', () => {
    const r = ok('echo a > b < c 2>&1');
    expect(r.text).toBe('echo a > b < c 2>&1');
    expect(r.uses).toEqual([]);
  });

  it('is one pass: the output is never rescanned', () => {
    const t: CommandAlias[] = [{ name: 'a', text: 'x y' }];
    expect(ok('<@a> <@a>', t).text).toBe('x y x y');
  });

  it.each([
    ['glued before', 'a<@sbx> list'],
    ['glued after', '<@sbx>x list'],
    ['flag prefix', '--f=<@sbx> list'],
    ['path prefix', '/p/<@sbx> list'],
    ['quoted', '"<@sbx>" list'],
    ['single quoted', "'<@sbx>' list"],
  ])('refuses a stray <@ (%s)', (_label, text) => {
    const r = refused(text);
    expect(r.kind).toBe('stray');
    expect(r.rule).toContain('<@');
    expect(r.rule).toMatch(/whole token/);
  });

  it.each(['<@sbx:int> list', '<@X> list', '<@> list', '<@sbx:> list', '<@1a> list', '<@sbx list'])('refuses the reserved form %s', (text) => {
    const r = refused(text);
    expect(r.kind).toBe('reserved');
    expect(r.rule).toContain('<@name:...> is reserved for alias parameters (not available in this build)');
  });

  it('refuses an unknown alias by name', () => {
    const r = refused('<@nope> list');
    expect(r.kind).toBe('unknown');
    expect(r.alias).toBe('nope');
    expect(r.rule).toContain('<@nope>');
  });

  it('refuses every alias against an empty table (nothing expands without a signed definition)', () => {
    expect(refused('<@sbx> list', []).kind).toBe('unknown');
  });

  it(`allows ${ALIAS_MAX_USES} uses and refuses ${ALIAS_MAX_USES + 1}`, () => {
    const t: CommandAlias[] = [{ name: 'a', text: 'x' }];
    expect(ok(Array(ALIAS_MAX_USES).fill('<@a>').join(' '), t).uses).toHaveLength(ALIAS_MAX_USES);
    const r = refused(Array(ALIAS_MAX_USES + 1).fill('<@a>').join(' '), t);
    expect(r.kind).toBe('too-many');
  });

  it('allows an expanded line of 2048 characters and refuses 2049, naming the alias that grew it', () => {
    const t: CommandAlias[] = [{ name: 'big', text: 'x'.repeat(400) }];
    // 1 + 400 = 401 for `<@big>` replaced, plus a tail so that the line is exactly 2048.
    const tail = 'y'.repeat(2048 - 400 - 1);
    expect(ok(`<@big> ${tail}`, t).text).toHaveLength(2048);
    const r = refused(`<@big> ${tail}y`, t);
    expect(r.kind).toBe('too-long');
    expect(r.alias).toBe('big');
    expect(r.rule).toContain('<@big>');
  });

  it('keeps empty tokens (double spaces) as they are: the later parse refuses them', () => {
    expect(ok('<@sbx>  list').text).toBe('/usr/bin/sbx  list');
  });
});

describe('hasAliasMarker', () => {
  it('is true for any <@', () => {
    expect(hasAliasMarker('a <@x> b')).toBe(true);
    expect(hasAliasMarker('a<@x')).toBe(true);
    expect(hasAliasMarker('a < @x')).toBe(false);
  });
});

describe('aliasTextProblem', () => {
  it('accepts printable ASCII with single inner spaces', () => {
    expect(aliasTextProblem('/usr/bin/node /usr/bin/flow')).toBeUndefined();
    expect(aliasTextProblem('x'.repeat(512))).toBeUndefined();
    expect(aliasTextProblem('a')).toBeUndefined();
  });
  it.each([
    ['', 'empty'],
    ['x'.repeat(513), '512'],
    [' a', 'space'],
    ['a ', 'space'],
    ['a  b', 'space'],
    ['a\tb', 'printable'],
    ['caf\u00e9', 'printable'],
    ['a <@b>', '<@'],
    ['a <x:int> b', 'placeholder'],
    ['a <x> b', 'placeholder'],
  ])('refuses %j', (text, word) => {
    expect(aliasTextProblem(text)).toContain(word);
  });
});

describe('aliasTableProblem', () => {
  it('accepts a sorted, unique, well formed table', () => {
    expect(aliasTableProblem(table)).toBeUndefined();
  });
  it('refuses an unsorted table, a duplicate, a bad name, an unknown field', () => {
    expect(aliasTableProblem([table[1], table[0]])).toContain('sorted');
    expect(aliasTableProblem([table[0], table[0]])).toContain('duplicate');
    expect(aliasTableProblem([{ name: 'Flow', text: 'x' }])).toContain('name');
    expect(aliasTableProblem([{ name: '1a', text: 'x' }])).toContain('name');
    expect(aliasTableProblem([{ name: 'a'.repeat(33), text: 'x' }])).toContain('name');
    expect(aliasTableProblem([{ name: 'a', text: 'x', extra: 1 }])).toContain('unknown field');
    expect(aliasTableProblem([{ name: 'a' }])).toContain('text');
  });
  it('refuses an empty list (the field is omitted) and more than the limit', () => {
    expect(aliasTableProblem([])).toContain('omit');
    const many = Array.from({ length: ALIAS_MAX_COUNT + 1 }, (_, i) => ({ name: `a${String(i).padStart(2, '0')}`, text: 'x' }));
    expect(aliasTableProblem(many)).toContain(String(ALIAS_MAX_COUNT));
    expect(aliasTableProblem(many.slice(0, ALIAS_MAX_COUNT))).toBeUndefined();
  });
});
