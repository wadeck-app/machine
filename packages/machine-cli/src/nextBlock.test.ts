import { describe, expect, it } from 'vitest';
import { nextBlock, nextLines } from './nextBlock.js';

// The `Next:` block shared by the screens: a title line, then each step on its own indented line; a command is never in the middle of a sentence.

describe('nextBlock', () => {
  it('a title line, then one indented line per step', () => {
    expect(nextBlock(['machine status', 'machine log'])).toBe('\n  Next:\n    machine status\n    machine log\n');
  });

  it('a [command, note] pair aligns the notes on one column; a plain line gets no note', () => {
    expect(nextBlock([['machine join <relay>', 'on the other machine'], ['machine admin approve', 'here'], 'machine status'])).toBe(
      '\n  Next:\n    machine join <relay>    on the other machine\n    machine admin approve   here\n    machine status\n',
    );
  });

  it('a custom title', () => {
    expect(nextBlock(['machine admin approve'], 'Next, on the admin machine:')).toBe('\n  Next, on the admin machine:\n    machine admin approve\n');
  });

  it('nextLines is the same block without the surrounding line breaks, for callers that build an array of lines', () => {
    expect(nextLines(['machine status'])).toEqual(['  Next:', '    machine status']);
  });

  it('an empty list is a mistake of the caller and throws', () => {
    expect(() => nextBlock([])).toThrow(/internal: .*at least one step/);
  });
});
