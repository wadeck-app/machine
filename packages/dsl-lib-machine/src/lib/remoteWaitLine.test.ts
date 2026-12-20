import { describe, expect, it } from 'vitest';
import { skippedLine } from './remoteWaitLine.js';

describe('skippedLine: the machines the timer did not ask', () => {
  it('says nothing when none was held back', () => {
    expect(skippedLine([])).toBeNull();
  });

  it('names the offline machine and what to do', () => {
    expect(skippedLine([{ name: 'pc-wfollonier' }])).toBe('pc-wfollonier is offline, not asked automatically: Refresh tries it.');
    expect(skippedLine([{ name: 'a' }, { name: 'b' }])).toBe('a and b are offline, not asked automatically: Refresh tries them.');
  });
});
