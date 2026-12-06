import { describe, expect, it } from 'vitest';
import { prunedLines } from './allowText.js';

// The one sentence that `machine admin allow` and `machine policy allow` print when an edit dropped expired entries (before the 16 KiB size check).

describe('prunedLines', () => {
  it('is one short line with the count, singular or plural', () => {
    expect(prunedLines(1)).toEqual(['  removed 1 expired entry (it can no longer run anything)']);
    expect(prunedLines(100)).toEqual(['  removed 100 expired entries (they can no longer run anything)']);
  });
  it('is empty when nothing was dropped', () => {
    expect(prunedLines(0)).toEqual([]);
  });
});
