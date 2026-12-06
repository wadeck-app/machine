import { describe, expect, it } from 'vitest';
import type { PolicyEntry } from '@wadeck-app/machine-core';
import { prunedLines } from './allowText.js';

// The sentence that `machine admin allow` and `machine policy allow` print when an edit dropped expired entries (before the 16 KiB size check):
// it names the entries and says nothing is needed.

const NOW = 1_800_000_000;
const gone = (command: string, ago: number): PolicyEntry => ({ shell: 'sh', command, limits: { expiresAt: NOW - ago } });

describe('prunedLines', () => {
  it('names the entry, singular', () => {
    const lines = prunedLines([gone('git status', 3 * 86_400)], NOW);
    expect(lines[0]).toBe('  also removed 1 expired entry (it could no longer run anything), nothing to do:');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^ {4}sh {2}"git status" +\(expired 3 days ago \(.+\)\)$/);
  });
  it('names every entry, plural', () => {
    const lines = prunedLines([gone('git status', 3 * 86_400), gone('ls', 3600)], NOW);
    expect(lines[0]).toBe('  also removed 2 expired entries (they could no longer run anything), nothing to do:');
    expect(lines).toHaveLength(3);
  });
  it('lists at most 3 and counts the others', () => {
    const lines = prunedLines(Array.from({ length: 100 }, (_, i) => gone(`cmd ${i}`, 600)), NOW);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toContain('also removed 100 expired entries');
    expect(lines[4]).toBe('    ... and 97 more');
  });
  it('is empty when nothing was dropped', () => {
    expect(prunedLines([], NOW)).toEqual([]);
  });
});
