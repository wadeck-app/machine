import { describe, expect, it } from 'vitest';
import { inMachines } from './machineFilter.js';

// The machine filter of the lists: a set of machines, an empty set is "all machines".

describe('inMachines', () => {
  it('an empty choice keeps every machine', () => {
    expect(inMachines([], 'a')).toBe(true);
  });

  it('keeps a machine that is in the choice, drops the others', () => {
    expect(inMachines(['a', 'b'], 'b')).toBe(true);
    expect(inMachines(['a', 'b'], 'c')).toBe(false);
  });

  it('a machine that is not known is dropped by a non-empty choice, kept by an empty one', () => {
    expect(inMachines(['a'], undefined)).toBe(false);
    expect(inMachines([], undefined)).toBe(true);
  });
});
