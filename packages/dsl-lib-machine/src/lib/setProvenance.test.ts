import { describe, expect, it } from 'vitest';
import { provenanceLabel, provenanceNote } from './setProvenance.js';

const NOW = 1_800_000_000;

describe('set provenance wording (MACH-250)', () => {
  it('a set that was never delivered is "Not delivered yet"', () => {
    expect(provenanceLabel({ kind: 'pending-delivery', at: NOW - 600 }, NOW)).toBe('Not delivered yet');
    expect(provenanceNote({ kind: 'pending-delivery', at: NOW - 600 }, 'thinkcentre', NOW)).toBe('You asked thinkcentre for this 10 min ago and it has not answered since. Allow signs the entries you tick now: thinkcentre gets them when it is reachable.');
  });

  it('a set known from an earlier read is "As of <ago>"', () => {
    expect(provenanceLabel({ kind: 'as-of', at: NOW - 3 * 3600 }, NOW)).toBe('As of 3 h ago');
    expect(provenanceNote({ kind: 'as-of', at: NOW - 3 * 3600 }, 'thinkcentre', NOW)).toBe('thinkcentre did not answer: this is what it held 3 h ago. Allow signs the entries you tick now: thinkcentre gets them when it is reachable.');
  });
});
