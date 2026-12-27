import { describe, expect, it } from 'vitest';
import { DEFAULT_KEEP, EXTENSION_DEFAULT_KEEP, KEEP_PRESETS, MAX_CUSTOM_DURATIONS, MAX_CUSTOM_MINUTES, MIN_CUSTOM_MINUTES, formatCountdown, keepChoices, keepMs, longestKeepMs, parseCustomMinutes, parseKeep } from './keepTiming.js';
import { KEEP_CHOICES } from './messages.js';

describe('the presets are the ones of the page key chip', () => {
  it('values, labels and durations', () => {
    expect(KEEP_PRESETS.map(p => [p.value, p.label, p.ms])).toEqual([
      ['1', '1 min', 60_000],
      ['5', '5 min', 300_000],
      ['15', '15 min', 900_000],
      ['30', '30 min', 1_800_000],
      ['60', '1 h', 3_600_000],
      ['ask', 'Ask every time', null],
    ]);
    expect(DEFAULT_KEEP).toBe('5');
    // The extension starts at 1 h (a passphrase typed in a popup is not retyped every 5 min); the page chip stays at 5 min.
    expect(EXTENSION_DEFAULT_KEEP).toBe('60');
    expect(KEEP_PRESETS.map(p => p.value)).toContain(EXTENSION_DEFAULT_KEEP);
  });

  it('the protocol list (messages.ts) is derived from the presets: one source', () => {
    expect([...KEEP_CHOICES]).toEqual(KEEP_PRESETS.map(p => p.value));
  });
});

describe('formatCountdown', () => {
  it('rounds up to the second so an unlocked key never shows 0:00', () => {
    expect(formatCountdown(272_100)).toBe('4:33');
    expect(formatCountdown(1)).toBe('0:01');
    expect(formatCountdown(0)).toBe('0:00');
    expect(formatCountdown(-5)).toBe('0:00');
  });
});

describe('custom durations: whole minutes, bounded, named errors', () => {
  it('accepts a whole number of minutes between the bounds', () => {
    expect(parseCustomMinutes('45')).toEqual({ ok: true, minutes: 45 });
    // The minimum is itself a preset (1 min): the lowest NEW duration is 2.
    expect(parseCustomMinutes(String(MIN_CUSTOM_MINUTES + 1))).toEqual({ ok: true, minutes: MIN_CUSTOM_MINUTES + 1 });
    expect(parseCustomMinutes(String(MAX_CUSTOM_MINUTES))).toEqual({ ok: true, minutes: MAX_CUSTOM_MINUTES });
  });

  it.each(['', ' ', '0', '-3', '1.5', '1e2', '0x10', '045', 'abc', '45 ', '+5', String(MAX_CUSTOM_MINUTES + 1), '99999999999999999999'])('refuses %j and says the rule', text => {
    const r = parseCustomMinutes(text);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/minutes/);
    }
  });

  it('refuses a duration that is already a preset, with the fix', () => {
    const r = parseCustomMinutes('15');
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) {
      expect(r.message).toMatch(/already.*15 min/);
    }
  });

  it('the maximum is explicit and finite', () => {
    expect(MAX_CUSTOM_MINUTES).toBe(240);
    expect(MAX_CUSTOM_DURATIONS).toBeGreaterThan(0);
  });
});

describe('keepChoices / keepMs / parseKeep with the user durations', () => {
  it('lists presets then custom durations in ascending order, "ask" last', () => {
    const list = keepChoices([90, 45]);
    expect(list.map(c => c.value)).toEqual(['1', '5', '15', '30', '45', '60', '90', 'ask']);
    expect(list.find(c => c.value === '90')).toMatchObject({ label: '1 h 30', ms: 5_400_000, custom: true });
    expect(list.find(c => c.value === '45')).toMatchObject({ label: '45 min', custom: true });
    expect(list.find(c => c.value === '60')).toMatchObject({ custom: false });
  });

  it('keepMs: minutes, null for ask, undefined (loud) for an unknown choice', () => {
    expect(keepMs('45', [45])).toBe(2_700_000);
    expect(keepMs('ask', [])).toBeNull();
    expect(() => keepMs('45', [])).toThrow(/45.*not one of the choices/);
  });

  it('longestKeepMs is the bound of Extend: the longest of presets and custom', () => {
    expect(longestKeepMs([])).toBe(3_600_000);
    expect(longestKeepMs([120])).toBe(7_200_000);
  });

  it('parseKeep accepts only a known choice', () => {
    expect(parseKeep('ask', [])).toEqual({ ok: true, keep: 'ask' });
    expect(parseKeep('45', [45])).toEqual({ ok: true, keep: '45' });
    expect(parseKeep('45', [])).toMatchObject({ ok: false });
    expect(parseKeep(5, [])).toMatchObject({ ok: false });
  });
});
