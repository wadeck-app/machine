import { describe, expect, it } from 'vitest';
import { aliasNamesOf, splitAliasUse } from './aliasUse.js';

describe('aliasNamesOf', () => {
  it('lists each name once, in order', () => {
    expect(aliasNamesOf('<@flow> show <@sbx> <@flow>')).toEqual(['flow', 'sbx']);
  });
  it('is empty without an alias, and ignores typed placeholders', () => {
    expect(aliasNamesOf('task list <id:name>')).toEqual([]);
    expect(aliasNamesOf('')).toEqual([]);
  });
});

describe('splitAliasUse', () => {
  it('cuts around the tokens and keeps the rest verbatim', () => {
    expect(splitAliasUse('run <@flow> show')).toEqual([{ kind: 'text', text: 'run ' }, { kind: 'alias', name: 'flow' }, { kind: 'text', text: ' show' }]);
  });
  it('a text that starts or ends with a token has no empty part', () => {
    expect(splitAliasUse('<@a><@b>')).toEqual([{ kind: 'alias', name: 'a' }, { kind: 'alias', name: 'b' }]);
  });
  it('a text without alias is one part', () => {
    expect(splitAliasUse('ls -l')).toEqual([{ kind: 'text', text: 'ls -l' }]);
    expect(splitAliasUse('')).toEqual([]);
  });
});
