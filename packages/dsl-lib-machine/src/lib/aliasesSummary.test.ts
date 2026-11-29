import { describe, expect, it } from 'vitest';
import { aliasesSummary } from './aliasesSummary.js';

// The Aliases cell of the Machines table shows the first alias and how many more there are: the whole list is the tooltip and the row details (UX review 6, 1).

describe('aliasesSummary', () => {
  it('no alias: nothing to show', () => {
    expect(aliasesSummary('')).toEqual({ first: '', more: 0 });
  });

  it('one alias: shown whole, nothing more', () => {
    expect(aliasesSummary('tc')).toEqual({ first: 'tc', more: 0 });
  });

  it('several aliases: the first, then how many more', () => {
    expect(aliasesSummary('tc, think, office')).toEqual({ first: 'tc', more: 2 });
  });

  it('the origin of an alias stays with it: "tc (local)" is one alias, never cut at the parenthesis', () => {
    expect(aliasesSummary('tc (local), work (network)')).toEqual({ first: 'tc (local)', more: 1 });
  });

  it('a 60-character alias is one alias, whole (the cell cuts it at its width, the tooltip has it all)', () => {
    const long = 'a'.repeat(60);
    expect(aliasesSummary(`${long}, ${long}b, short`)).toEqual({ first: long, more: 2 });
  });
});
