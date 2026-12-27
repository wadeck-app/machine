import { describe, expect, it } from 'vitest';
import { rowActionTips } from './rowActionTips.js';

// What each icon of the Actions column DOES, in one short sentence, per kind of row (MACH-111): a name alone told the owner nothing.

describe('rowActionTips', () => {
  it('a waiting request: Deny answers the caller who waits', () => {
    const t = rowActionTips('held');
    expect(t.deny).toBe('Refuse this request: the caller who waits is told no (you may give a reason).');
    expect(t.allow).toBe('Sign this command as allowed, for the lifetime of "Allow for".');
    expect(t.dismiss).toBeUndefined();
  });

  it('a set: Allow signs the ticked entries, Deny refuses the whole set', () => {
    const t = rowActionTips('set');
    expect(t.allow).toBe('Sign the ticked entries as allowed, for the lifetime of "Allow for".');
    expect(t.deny).toBe('Refuse the whole set: the caller who waits is told no (you may give a reason).');
  });

  it('a request refused earlier: Deny only hides the row in this browser, nothing is sent', () => {
    expect(rowActionTips('refused').deny).toBe('Hide this row in this browser. Nothing is signed or sent: nobody waits for an answer.');
  });

  it('a notice reported by another machine: Dismiss removes it locally and says how it differs from Deny', () => {
    const t = rowActionTips('notice');
    expect(t.dismiss).toBe('Remove this report from this machine. Local only: nothing is signed or sent, nobody is answered.');
    expect(t.deny).toBeUndefined();
  });

  it('every tip is one sentence of 25 words at most', () => {
    for (const kind of ['held', 'set', 'refused', 'notice'] as const) {
      for (const tip of Object.values(rowActionTips(kind))) {
        if (tip !== undefined) {
          expect(tip.split(/\s+/).length, tip).toBeLessThanOrEqual(25);
        }
      }
    }
  });
});
