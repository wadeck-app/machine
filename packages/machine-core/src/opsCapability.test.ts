import { describe, expect, it } from 'vitest';
import { emptyOpsCapability, parseOpsCapability, queryOpsCapability, recordOpsCapability } from './opsCapability.js';

// The capability gate data (policy-deltas-candidate.md section 7): positive only, a LEVEL, recorded after a target answered; unknown = not capable.

const T = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const U = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';

describe('query', () => {
  it('a target never heard of is NOT capable, and the message says how to learn', () => {
    const q = queryOpsCapability(emptyOpsCapability(), T, { name: 'mac-m2' });
    expect(q).toMatchObject({ capable: false, known: false });
    expect(q.message).toMatch(/mac-m2 is not known to support restrictions.*machine admin policy refresh mac-m2.*whole policy/);
  });
  it('a recorded level that reaches the needed one is capable', () => {
    const rec = recordOpsCapability(emptyOpsCapability(), { target: T, level: 1, source: 'op-status', now: 100 });
    expect(queryOpsCapability(rec, T, { name: 'm', now: 160 })).toMatchObject({ capable: true, known: true, level: 1, at: 100, source: 'op-status' });
  });
  it('level 0 (no hard links, or no support) is known and NOT capable, with its own message', () => {
    const rec = recordOpsCapability(emptyOpsCapability(), { target: T, level: 0, source: 'policy-read', now: 100 });
    const q = queryOpsCapability(rec, T, { name: 'm' });
    expect(q).toMatchObject({ capable: false, known: true, level: 0 });
    expect(q.message).toMatch(/cannot hold restrictions/);
  });
  it('a level below the needed one is not capable', () => {
    const rec = recordOpsCapability(emptyOpsCapability(), { target: T, level: 1, source: 'admitted', now: 100 });
    const q = queryOpsCapability(rec, T, { name: 'm', need: 2 });
    expect(q.capable).toBe(false);
    expect(q.message).toMatch(/level 1.*needs 2.*update/);
  });
  it('another target is unaffected', () => {
    const rec = recordOpsCapability(emptyOpsCapability(), { target: T, level: 1, source: 'op-status', now: 1 });
    expect(queryOpsCapability(rec, U, { name: 'm' }).known).toBe(false);
  });
});

describe('record', () => {
  it('a newer answer replaces the older one, a LOWER level too (a downgrade seen is data, not noise)', () => {
    let rec = recordOpsCapability(emptyOpsCapability(), { target: T, level: 1, source: 'op-status', now: 100 });
    rec = recordOpsCapability(rec, { target: T, level: 0, source: 'policy-read', now: 200 });
    expect(rec.targets[T]).toEqual({ level: 0, source: 'policy-read', at: 200 });
  });
  it('an OLDER answer never replaces a newer one', () => {
    let rec = recordOpsCapability(emptyOpsCapability(), { target: T, level: 1, source: 'op-status', now: 200 });
    rec = recordOpsCapability(rec, { target: T, level: 0, source: 'policy-read', now: 100 });
    expect(rec.targets[T]?.level).toBe(1);
  });
  it('does not mutate its input', () => {
    const before = emptyOpsCapability();
    recordOpsCapability(before, { target: T, level: 1, source: 'op-status', now: 1 });
    expect(before.targets).toEqual({});
  });
  it('refuses a bad target uuid or level loudly', () => {
    expect(() => recordOpsCapability(emptyOpsCapability(), { target: 'x', level: 1, source: 'op-status', now: 1 })).toThrow(/uuid/);
    expect(() => recordOpsCapability(emptyOpsCapability(), { target: T, level: -1, source: 'op-status', now: 1 })).toThrow(/level/);
  });
});

describe('parse', () => {
  it('round-trips', () => {
    const rec = recordOpsCapability(emptyOpsCapability(), { target: T, level: 1, source: 'admitted', now: 5 });
    expect(parseOpsCapability(JSON.parse(JSON.stringify(rec)))).toEqual({ ok: true, record: rec });
  });
  it.each([
    ['not an object', 5],
    ['a wrong version', { v: 2, targets: {} }],
    ['an unknown field', { v: 1, targets: {}, x: 1 }],
    ['a bad uuid key', { v: 1, targets: { nope: { level: 1, source: 'op-status', at: 1 } } }],
    ['a bad source', { v: 1, targets: { [T]: { level: 1, source: 'guess', at: 1 } } }],
    ['a bad level', { v: 1, targets: { [T]: { level: 1.5, source: 'op-status', at: 1 } } }],
  ])('refuses %s', (_n, raw) => {
    const r = parseOpsCapability(raw);
    expect(r.ok).toBe(false);
  });
});
