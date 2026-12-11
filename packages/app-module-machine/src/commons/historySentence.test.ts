import { describe, expect, it } from 'vitest';
import { historyTextTitle, shortHistorySentence } from './historySentence.js';

describe('shortHistorySentence', () => {
  it('keeps a sentence of 10 words or fewer', () => {
    expect(shortHistorySentence('sh "uptime" -> exit 0 in 1.5 s')).toBe('sh "uptime" -> exit 0 in 1.5 s');
  });
  it('cuts a longer one after 10 words with an ellipsis', () => {
    expect(shortHistorySentence('one two three four five six seven eight nine ten eleven twelve')).toBe('one two three four five six ... ten eleven twelve');
  });
});

describe('historyTextTitle', () => {
  it('is the raw line when nothing was cut, the whole sentence first when it was', () => {
    expect(historyTextTitle('a b', 'a b', 'refused (reason: x)')).toBe('refused (reason: x)');
    expect(historyTextTitle('a b', 'a b', undefined)).toBeUndefined();
    expect(historyTextTitle('a b c', 'a ... c', 'ev')).toBe('a b c [ev]');
    expect(historyTextTitle('a b c', 'a ... c', undefined)).toBe('a b c');
  });
});
