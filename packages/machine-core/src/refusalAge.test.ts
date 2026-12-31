import { describe, expect, it } from 'vitest';
import { DEFAULT_REFUSED_KEEP_DAYS, isOldRefusal, oldRefusalNotices, parseRequestsSettings, splitOldRefusals } from './refusalAge.js';

const NOW = 1_800_000_000;
const DAY = 86_400;
const FILE = '/cfg/requests-settings.json';

describe('isOldRefusal', () => {
  it('is old only when the last refusal is OLDER than the days kept', () => {
    expect(isOldRefusal(NOW - DAY, NOW, 1)).toBe(false);
    expect(isOldRefusal(NOW - DAY - 1, NOW, 1)).toBe(true);
    expect(isOldRefusal(NOW - 2 * DAY, NOW, 3)).toBe(false);
  });
});

describe('splitOldRefusals', () => {
  const group = (command: string, age: number) => ({ command, lastSeen: NOW - age });

  it('leaves out the old groups and takes them out of the total', () => {
    const split = splitOldRefusals({ pending: [group('a', 10), group('b', 3 * DAY)], pendingTotal: 2 }, NOW, 1);
    expect(split).toEqual({ pending: [group('a', 10)], pendingTotal: 1, hidden: 1 });
  });

  it('a cut list: once one listed group is old, every group beyond the cut is older', () => {
    const split = splitOldRefusals({ pending: [group('a', 10), group('b', 3 * DAY)], pendingTotal: 50 }, NOW, 1);
    expect(split).toMatchObject({ pendingTotal: 1, hidden: 49 });
    expect(splitOldRefusals({ pending: [group('a', 10)], pendingTotal: 50 }, NOW, 1)).toMatchObject({ pendingTotal: 50, hidden: 0 });
  });

  it('moves the times of a peer onto this clock', () => {
    expect(splitOldRefusals({ pending: [group('a', DAY + 100)], pendingTotal: 1 }, NOW, 1, 200).hidden).toBe(0);
  });
});

describe('oldRefusalNotices', () => {
  const notice = (command: string, age: number, state: 'held' | 'refused' = 'refused') => ({ machine: 'm', peer: 'p', shell: 'sh', command, state, receivedAt: NOW - age });

  it('judges a command by its LAST report, and never a held one', () => {
    const rows = [notice('again', 10), notice('again', 3 * DAY), notice('gone', 3 * DAY), notice('held', 3 * DAY, 'held')];
    const { isOld, hidden } = oldRefusalNotices(rows, NOW, 1);
    expect(rows.map(isOld)).toEqual([false, false, true, false]);
    expect(hidden).toBe(1);
  });
});

describe('parseRequestsSettings', () => {
  it('defaults to 1 day without a file', () => {
    expect(parseRequestsSettings(undefined, FILE)).toEqual({ refusedKeepDays: DEFAULT_REFUSED_KEEP_DAYS });
    expect(DEFAULT_REFUSED_KEEP_DAYS).toBe(1);
  });

  it('reads the number of days', () => {
    expect(parseRequestsSettings('{"v":1,"refusedKeepDays":7}', FILE)).toEqual({ refusedKeepDays: 7 });
  });

  it.each(['{', '[]', '{"v":2}', '{"v":1,"other":1}', '{"v":1,"refusedKeepDays":0}', '{"v":1,"refusedKeepDays":1.5}', '{"v":1,"refusedKeepDays":"2"}'])('refuses %s with the file and the fix', (text) => {
    expect(() => parseRequestsSettings(text, FILE)).toThrow(/requests-settings\.json cannot be used.*Fix:/);
  });
});
