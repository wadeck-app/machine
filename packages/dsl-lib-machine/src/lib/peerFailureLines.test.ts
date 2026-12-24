import { describe, expect, it } from 'vitest';
import { peerFailureLines } from './peerFailureLines.js';

// MACH-214 (T7): a machine that did not answer is told IN PLACE, with the action that fits its cause. Plain words; the technical cause is the tooltip.

const CANNOT = 'cannot reach mac-m2: cannot connect to "mac-m2": 192.0.2.10:7411 no answer';
const NO_KEY = 'thinkcentre does not list you as a notice recipient';

describe('peerFailureLines', () => {
  it('an unreachable machine: one plain line and Retry; the cause is the info text', () => {
    const [l] = peerFailureLines([{ name: 'mac-m2', message: CANNOT }], { self: 'yoga6', unlocked: false });
    expect(l).toMatchObject({ line: 'mac-m2 is unreachable: its requests are not shown.', retry: true, cause: CANNOT });
    expect(l?.command).toBeUndefined();
  });

  it('a machine that does not list this one: says what to do, points to Unlock while locked, and names the command that exists', () => {
    const [l] = peerFailureLines([{ name: 'thinkcentre', message: NO_KEY }], { self: 'yoga6', unlocked: false });
    expect(l?.line).toBe('thinkcentre does not send its requests to yoga6, so they are not shown. Unlock the admin key to read them now.');
    expect(l?.retry).toBe(false);
    expect(l?.command).toBe('machine admin notify-to yoga6');
    expect(l?.commandNote).toBe('Run it on the admin machine. It REPLACES the list: add every machine that must keep receiving notices (see `machine admin notify-to --list`).');
  });

  it('once the key is unlocked the line no longer asks to unlock', () => {
    const [l] = peerFailureLines([{ name: 'thinkcentre', message: NO_KEY }], { self: 'yoga6', unlocked: true });
    expect(l?.line).toBe('thinkcentre does not send its requests to yoga6, so they are not shown.');
  });

  it('other causes (too old, read failed) are not told here: the chip says them', () => {
    expect(peerFailureLines([{ name: 'a', message: 'a is too old to list its requests' }, { name: 'b', message: 'boom' }], { self: 'y', unlocked: false })).toEqual([]);
  });
});
