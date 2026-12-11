import { describe, expect, it } from 'vitest';
import { BATCH_LIFETIME_MORE_OPTIONS, BATCH_LIFETIME_OPTIONS, choiceOfBatchOption } from './lifetimeChoice.js';
import { ALLOW_LIFETIME_KEY, ALLOW_LIFETIME_OPTIONS, DEFAULT_ALLOW_LIFETIME, readAllowLifetime, rowAllowFlags, writeAllowLifetime } from './allowLifetimePref.js';
import type { StyleStorage } from './allowStyle.js';

const memory = (initial: Record<string, string> = {}): StyleStorage & { data: Record<string, string> } => {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
};

describe('the lifetime the row Allow signs with (dropdown "Allow for" of the table header)', () => {
  it('the key is scoped to the machine module and the default is Once (the lifetime the dialog proposed for a request somebody waits for)', () => {
    expect(ALLOW_LIFETIME_KEY).toBe('machine:requests:allowLifetime');
    expect(DEFAULT_ALLOW_LIFETIME).toBe('once');
  });

  it('offers exactly the lifetimes of the batch bar (buttons and More...), no other duration, each one known to the batch choice', () => {
    const batch = [...BATCH_LIFETIME_OPTIONS, ...BATCH_LIFETIME_MORE_OPTIONS];
    expect(ALLOW_LIFETIME_OPTIONS.map((o) => o.value).sort()).toEqual(batch.map((o) => o.id).sort());
    for (const o of ALLOW_LIFETIME_OPTIONS) {
      expect(o.label).toBe(batch.find((b) => b.id === o.value)?.label);
      expect(() => choiceOfBatchOption(o.value)).not.toThrow();
    }
  });

  it('reads the default when nothing is stored', () => {
    expect(readAllowLifetime(memory())).toEqual({ id: 'once' });
  });

  it('round-trips every option', () => {
    for (const o of ALLOW_LIFETIME_OPTIONS) {
      const s = memory();
      expect(writeAllowLifetime(s, o.value)).toBeUndefined();
      expect(s.data[ALLOW_LIFETIME_KEY]).toBe(o.value);
      expect(readAllowLifetime(s)).toEqual({ id: o.value });
    }
  });

  it('a stored value that is not an option is reported with the fix, and the default applies', () => {
    const r = readAllowLifetime(memory({ [ALLOW_LIFETIME_KEY]: '99y' }));
    expect(r.id).toBe('once');
    expect(r.problem).toMatch(/"99y".*Once is used.*pick one/);
  });

  it('unreadable storage is reported with the consequence', () => {
    const broken: StyleStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => undefined };
    expect(readAllowLifetime(broken)).toMatchObject({ id: 'once', problem: expect.stringMatching(/denied.*not remembered/) });
  });

  it('a write that fails says the choice is kept for this page only', () => {
    const broken: StyleStorage = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    expect(writeAllowLifetime(broken, '1d')).toMatch(/quota.*this page only/);
  });

  it('refuses to write an id that is not an option (a bug of the caller fails loudly)', () => {
    expect(() => writeAllowLifetime(memory(), '99y')).toThrow(/"99y".*Known: once/);
  });
});

describe('what asks a second click in Safer mode (the risky lifetimes)', () => {
  it('nothing when Safer mode is off, whatever the lifetime', () => {
    expect(rowAllowFlags({ saferMode: false, unlocked: true, lifetimeId: 'permanent' })).toEqual([]);
  });

  it('Permanent and 30 days are flagged, Once, 15 min, 1 hour, 1 day and 1 week are not', () => {
    const flagged = ALLOW_LIFETIME_OPTIONS.filter((o) => rowAllowFlags({ saferMode: true, unlocked: true, lifetimeId: o.value }).length > 0).map((o) => o.value);
    expect(flagged.sort()).toEqual(['30d', 'permanent']);
  });

  it('a locked key needs no second click: the passphrase is the explicit step', () => {
    expect(rowAllowFlags({ saferMode: true, unlocked: false, lifetimeId: 'permanent' })).toEqual([]);
  });

  it('a caller ask that is risky flags the row even with a small lifetime', () => {
    expect(rowAllowFlags({ saferMode: true, unlocked: true, lifetimeId: 'once', ask: { for: 'permanent' } })[0]).toMatch(/the caller asked for/);
  });
});
