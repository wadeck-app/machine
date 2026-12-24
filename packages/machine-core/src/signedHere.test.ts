import { describe, expect, it } from 'vitest';
import { layoutSignedHere, type SignedHereRow } from './signedHere.js';

// `machine requests` also lists what THIS machine signed for the others, in the words of the page (lifeStatus.ts).

const rows: SignedHereRow[] = [
  { machine: 'thinkcentre', pendingVersion: 6, pendingState: 'not-delivered', cause: 'thinkcentre is offline (connect ETIMEDOUT)', installedVersion: 5 },
  { machine: 'mac-m2', installedVersion: 50 },
  { machine: 'pi-lab', pendingVersion: 2, pendingState: 'signed' },
];

describe('layoutSignedHere', () => {
  it('prints nothing when this machine signed nothing for another machine', () => {
    expect(layoutSignedHere([])).toEqual([]);
  });

  it('one aligned row per machine: the words of the page, the cause of a delivery that failed, the installed version', () => {
    const lines = layoutSignedHere(rows);
    expect(lines[0]).toBe('SIGNED HERE  (policies this machine signed for other machines)');
    const text = lines.join('\n');
    expect(text).toMatch(/thinkcentre\s+v6\s+Not delivered: thinkcentre is offline \(connect ETIMEDOUT\)\s+\(v5 installed\)/);
    expect(text).toMatch(/mac-m2\s+v50\s+Installed/);
    expect(text).toMatch(/pi-lab\s+v2\s+Signed\s+\(pending, not yet confirmed by pi-lab\)/);
  });

  it('a pending policy that is not delivered tells the next step once, under the table', () => {
    const lines = layoutSignedHere(rows);
    expect(lines.slice(-3)).toEqual(['A policy that is not delivered is NOT in force.', 'Read what the machine holds: `machine admin policy refresh <machine>`', 'Send the recorded one again: `machine admin distribute --policy <file>`']);
  });

  it('no next-step line when nothing is waiting', () => {
    expect(layoutSignedHere([{ machine: 'mac-m2', installedVersion: 50 }]).join('\n')).not.toMatch(/NOT in force/);
  });

  it('a Not delivered row without its cause is a bug (no status without its why)', () => {
    expect(() => layoutSignedHere([{ machine: 'x', pendingVersion: 1, pendingState: 'not-delivered' }])).toThrow(/cause/);
  });

  it('printable ASCII and bounded width whatever the cause says', () => {
    const lines = layoutSignedHere([{ machine: 'm', pendingVersion: 1, pendingState: 'not-delivered', cause: `bad\u001b[31m${'x'.repeat(400)}` }]);
    for (const l of lines) {
      expect(l.length).toBeLessThanOrEqual(100);
      expect(l).toMatch(/^[\x20-\x7e]*$/);
    }
  });
});
