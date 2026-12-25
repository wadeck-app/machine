import { describe, expect, it } from 'vitest';
import { peerFailureLines } from './peerFailureLines.js';

// MACH-214 (T7): a machine that did not answer is told IN PLACE, with the action that fits its cause. Plain words; the technical cause is the tooltip.

const CANNOT = 'cannot reach mac-m2: cannot connect to "mac-m2": 192.0.2.10:7411 no answer';
const NO_KEY = 'thinkcentre does not list you as a notice recipient';

describe('peerFailureLines', () => {
  it('a PIN refusal is never an empty list: the machine keeps a line naming the cause and the fix, with Retry', () => {
    const [l] = peerFailureLines([{ name: 'laptop', message: 'Sensitive action cancelled: PIN not entered' }], { self: 'yoga6', unlocked: false });
    expect(l).toMatchObject({ line: 'laptop: the app-core PIN was not entered, so its requests are not read. Press Retry and enter the PIN, or ask the owner of the module route to make listing PIN-free.', retry: true });
  });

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

// MACH-250: a machine that does not answer still lists what is kept here; the line says so and offers the wake. `asleep` is told only when the cause says a wake was tried and got no answer.
describe('peerFailureLines: a machine that does not answer but whose requests are kept here', () => {
  const WAKE_FAILED = 'no answer from "thinkcentre" after 60 s and 3 magic packets. Wake-on-LAN gives no acknowledgement, so this cannot say which step failed';

  it('unreachable with something kept: says what is shown and as of when, offers Retry and Wake', () => {
    const [l] = peerFailureLines([{ name: 'thinkcentre', uuid: 'u1', message: CANNOT, kept: { asOf: '3 h ago' } }], { self: 'yoga6', unlocked: false });
    expect(l).toMatchObject({ uuid: 'u1', retry: true, wake: true });
    expect(l?.line).toBe('thinkcentre did not answer: its requests are shown as they were 3 h ago, with what you sent it since.');
  });

  it('unreachable with something kept but never read: only what was sent', () => {
    const [l] = peerFailureLines([{ name: 'thinkcentre', uuid: 'u1', message: CANNOT, kept: {} }], { self: 'yoga6', unlocked: false });
    expect(l?.line).toBe('thinkcentre did not answer: what you sent it is shown, nothing else is known about it.');
    expect(l?.wake).toBe(true);
  });

  it('an unreachable machine with nothing kept keeps its line, and can be woken too', () => {
    const [l] = peerFailureLines([{ name: 'mac-m2', uuid: 'u2', message: CANNOT }], { self: 'yoga6', unlocked: false });
    expect(l?.line).toBe('mac-m2 is unreachable: its requests are not shown.');
    expect(l?.wake).toBe(true);
  });

  it('a wake that got no answer is the asleep kind: told as it is (no claim beyond the proof), Retry and Wake again', () => {
    const [l] = peerFailureLines([{ name: 'thinkcentre', uuid: 'u1', message: WAKE_FAILED, kept: { asOf: '3 h ago' } }], { self: 'yoga6', unlocked: false });
    expect(l?.line).toBe('thinkcentre did not answer a wake signal: it is asleep or off. Its requests are shown as they were 3 h ago, with what you sent it since.');
    expect(l).toMatchObject({ retry: true, wake: true });
  });

  it('a machine that does not list this one has no Wake (it is awake: it refused)', () => {
    const [l] = peerFailureLines([{ name: 'thinkcentre', uuid: 'u1', message: NO_KEY }], { self: 'yoga6', unlocked: false });
    expect(l?.wake).toBeFalsy();
  });
});
