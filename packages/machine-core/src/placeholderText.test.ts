import { describe, expect, it } from 'vitest';
import { parseTypeSpec } from './typedParams.js';
import { describePlaceholder, splitTypedText } from './placeholderText.js';

describe('splitTypedText', () => {
  it('returns one text segment for a command without placeholder', () => {
    expect(splitTypedText('orch logs job1 --tail 5')).toEqual([{ kind: 'text', text: 'orch logs job1 --tail 5' }]);
  });

  it('returns nothing for an empty text', () => {
    expect(splitTypedText('')).toEqual([]);
  });

  it('cuts a typed entry around each placeholder and keeps every character', () => {
    const text = 'orch logs <job:name> --tail <n:int(1,500)>';
    const parts = splitTypedText(text);
    expect(parts.map((p) => p.text).join('')).toBe(text);
    expect(parts.filter((p) => p.kind === 'placeholder').map((p) => p.text)).toEqual(['<job:name>', '<n:int(1,500)>']);
    expect(parts[0]).toEqual({ kind: 'text', text: 'orch logs ' });
  });

  it('keeps a flag prefix as plain text and the placeholder alone', () => {
    const parts = splitTypedText('journalctl --lines=<n:int(1,500)> --no-pager');
    expect(parts.map((p) => p.text)).toEqual(['journalctl --lines=', '<n:int(1,500)>', ' --no-pager']);
    expect(parts[1]).toMatchObject({ kind: 'placeholder', label: 'n', spec: { kind: 'int', min: 1, max: 500 } });
  });

  it('reads a placeholder at the very end and a lone placeholder', () => {
    expect(splitTypedText('<a:uuid>').map((p) => p.kind)).toEqual(['placeholder']);
  });

  it.each([
    'task show <id:hexid(>',
    'task show <id:unknown>',
    'task show <n:int(5,1)>',
    'task show <x',
    'task show <:int>',
    'task show <a:b:c>',
    'echo a > file',
    String.raw`echo <C:\x`,
    'task show <n:int(1,5)>x',
  ])('shows a malformed or non-placeholder text exactly as written, without throwing: %s', (text) => {
    const parts = splitTypedText(text);
    expect(parts.map((p) => p.text).join('')).toBe(text);
    expect(parts.filter((p) => p.kind === 'placeholder')).toEqual([]);
  });

  it('keeps a good placeholder next to a malformed one', () => {
    const parts = splitTypedText('a <n:int(1,5)> <x:nope>');
    expect(parts.filter((p) => p.kind === 'placeholder').map((p) => p.text)).toEqual(['<n:int(1,5)>']);
    expect(parts.map((p) => p.text).join('')).toBe('a <n:int(1,5)> <x:nope>');
  });

  it('does not throw on a huge text', () => {
    const text = `a <n:int(1,5)> ${'x'.repeat(5000)}`;
    expect(splitTypedText(text).map((p) => p.text).join('')).toBe(text);
  });
});

describe('describePlaceholder', () => {
  it.each([
    ['int(1,500)', 'whole number from 1 to 500', '1', 'digits'],
    ['duration(1,3600)', 'duration', '1s', 'digits then s, m, h or d'],
    ['name', 'name of at most 64', 'job1', 'letters'],
    ['hexid(8)', '8 lower-case hexadecimal', '00000000', 'exactly 8'],
    ['uuid', 'UUID', '00000000-0000-0000-0000-000000000000', 'lower case'],
    ['enum(a.service|b.service)', 'one of: a.service, b.service', 'a.service', 'listed'],
  ])('%s: accepts, one example the validator accepts, and why a value is refused', (type, accepts, example, refusal) => {
    const d = describePlaceholder(parseTypeSpec(type), 'posix');
    expect(d.accepts).toContain(accepts);
    expect(d.example).toBe(example);
    expect(d.refusal.toLowerCase()).toContain(refusal);
  });
});
