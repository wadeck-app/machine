import { describe, expect, it } from 'vitest';
import type { PolicyEntry } from '@wadeck-app/machine-core';
import { prunedLines } from './allowText.js';

// What `machine admin allow` and `machine policy allow` print when an edit dropped expired entries (before the 16 KiB size check): ONE short line;
// the entries only when there are few (3 or fewer), so a long clean-up never floods the terminal.

const NOW = 1_800_000_000;
const gone = (command: string, ago: number): PolicyEntry => ({ shell: 'sh', command, limits: { expiresAt: NOW - ago } });

describe('prunedLines', () => {
  it('one entry: the line and the entry with how long ago', () => {
    const lines = prunedLines([gone('git status', 3 * 86_400)], NOW);
    expect(lines[0]).toBe('  also removed 1 expired entry');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^ {4}sh {2}"git status" {2}\(expired 3 days ago \(.+\)\)$/);
  });
  it('three entries: all named', () => {
    const lines = prunedLines([gone('a', 600), gone('b', 600), gone('c', 600)], NOW);
    expect(lines[0]).toBe('  also removed 3 expired entries');
    expect(lines).toHaveLength(4);
  });
  it('more than three: ONE line, no entry text', () => {
    expect(prunedLines(Array.from({ length: 8 }, (_, i) => gone(`cmd ${i}`, 600)), NOW)).toEqual(['  also removed 8 expired entries']);
  });
  it('is empty when nothing was dropped', () => {
    expect(prunedLines([], NOW)).toEqual([]);
  });
});
