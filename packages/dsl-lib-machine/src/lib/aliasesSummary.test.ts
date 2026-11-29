import { describe, expect, it } from 'vitest';
import { aliasesSummary, THIS_MACHINE_ONLY, THIS_MACHINE_ONLY_TOOLTIP } from './aliasesSummary.js';

// The Aliases cell of the Machines table shows the first alias and how many more there are: the whole list is the tooltip and the row details (UX review 6, 1). Every alias is a
// network alias and is plain; only a local alias that exists on this machine only carries "(this machine only)" (UX review 7).

describe('aliasesSummary', () => {
  it('no alias: nothing to show', () => {
    expect(aliasesSummary('')).toEqual({ first: '', more: 0, firstThisMachineOnly: false });
  });

  it('one alias: shown whole, nothing more', () => {
    expect(aliasesSummary('tc')).toEqual({ first: 'tc', more: 0, firstThisMachineOnly: false });
  });

  it('several aliases: the first, then how many more', () => {
    expect(aliasesSummary('tc, think, office')).toEqual({ first: 'tc', more: 2, firstThisMachineOnly: false });
  });

  it('a local alias of this machine only: the alias is shown without its mark, the mark is a flag (the cell writes it muted)', () => {
    expect(aliasesSummary('tc (this machine only)')).toEqual({ first: 'tc', more: 0, firstThisMachineOnly: true });
    expect(aliasesSummary('tc (this machine only), work')).toEqual({ first: 'tc', more: 1, firstThisMachineOnly: true });
  });

  it('the mark of another alias than the first does not mark the first, and the "+N" still counts it as one alias (never cut at the parenthesis)', () => {
    expect(aliasesSummary('work, tc (this machine only)')).toEqual({ first: 'work', more: 1, firstThisMachineOnly: false });
  });

  it('a 60-character alias is one alias, whole (the cell cuts it at its width, the tooltip has it all)', () => {
    const long = 'a'.repeat(60);
    expect(aliasesSummary(`${long}, ${long}b, short`)).toEqual({ first: long, more: 2, firstThisMachineOnly: false });
  });

  it('the wording of the mark and of its tooltip', () => {
    expect(THIS_MACHINE_ONLY).toBe('(this machine only)');
    expect(THIS_MACHINE_ONLY_TOOLTIP).toBe('Not shared with the network: only this machine knows it.');
  });
});
