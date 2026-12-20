import { describe, expect, it } from 'vitest';
import { joinNames, noteWarning } from './peerFailureWording.js';

describe('joinNames', () => {
  it('names up to the limit, then counts', () => {
    expect(joinNames(['a'])).toBe('a');
    expect(joinNames(['a', 'b'])).toBe('a and b');
    expect(joinNames(['a', 'b', 'c'])).toBe('a, b and c');
    expect(joinNames(['a', 'b', 'c', 'd'], 3)).toBe('4 machines');
    expect(joinNames(['a', 'b', 'c', 'd'])).toBe('a, b, c and d');
  });
});

describe('noteWarning: what a machine says about its own list', () => {
  it('a short plain note stays as the line, named by its machine', () => {
    expect(noteWarning('thinkcentre', 'Showing 100 of 130 pending requests (the newest).')).toEqual({ line: 'thinkcentre: Showing 100 of 130 pending requests (the newest).' });
  });

  it.each([
    ['a path', 'usage.json is corrupt (not valid JSON at /home/u/.config/machine/usage.json)'],
    ['a command', 'update it with `machine cli update`'],
    ['a long text', 'x '.repeat(60)],
  ])('%s: one line naming the machine, the whole text in the details', (_name, note) => {
    expect(noteWarning('thinkcentre', note)).toEqual({ line: 'thinkcentre reports a problem with its list.', details: note });
  });
});
