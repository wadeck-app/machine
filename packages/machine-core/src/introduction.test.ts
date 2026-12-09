import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, newCandidacyRandom } from './index.js';
import {
  INTRODUCTION_DEFAULT_MINUTES,
  INTRODUCTION_FAILURES_PER_ADDRESS,
  INTRODUCTION_FAILURES_TOTAL,
  INTRODUCTION_MAX_MINUTES,
  IntroductionWindow,
  introductionMinutes,
  introductionPairSecret,
  newIntroductionKey,
  parseCandidacyFrame,
  parseIntroductionKey,
} from './introduction.js';

const KEY = 'ABCD-EFGH-JKMN-PQRS';
const publicKey = (): string => generateSigningKeyPair().publicKey;
const frame = (key: string, extra: Record<string, unknown> = {}) => ({ type: 'candidacy', name: 'laptop', hostname: 'laptop.lan', identityPublicKey: key, random: newCandidacyRandom(), uuid: '3f2b8c1e-7a4d-4e6f-9b0a-1c2d3e4f5a6b', ...extra });

describe('introduction key (relay-free.md 3.1, T-86)', () => {
  it('is 4 groups of 4 Crockford base32 characters (80 bits) and never repeats', () => {
    const keys = new Set(Array.from({ length: 50 }, () => newIntroductionKey()));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
  });

  it('parses what a human types: case, spaces, dashes, the Crockford look-alikes (O is 0, I and L are 1)', () => {
    expect(parseIntroductionKey('abcd efgh jkmn pqrs')).toEqual({ ok: true, key: KEY });
    expect(parseIntroductionKey('ABCDEFGHJKMNPQRS')).toEqual({ ok: true, key: KEY });
    expect(parseIntroductionKey(' 0o1i-1l00-0000-0000 ')).toEqual({ ok: true, key: '0011-1100-0000-0000' });
  });

  it('refuses a wrong length, a forbidden character, an empty text, each with the fix', () => {
    for (const bad of ['', 'ABCD-EFGH', 'ABCD-EFGH-JKMN-PQRS-TVWX', 'ABCD-EFGH-JKMN-PQR!', 'ABCD-EFGH-JKMN-PQRU']) {
      const r = parseIntroductionKey(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/machine admin invite/);
    }
  });

  it('the message of a refusal never contains what was typed (it may be a near miss of the key)', () => {
    const r = parseIntroductionKey('ABCD-EFGH-JKMN-PQR!');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).not.toMatch(/ABCD|PQR/);
  });
});

describe('pair secret derivation (domain machine/introduction/v1)', () => {
  it('is 32 bytes, deterministic, the same for every spelling of the key, and different for another key', () => {
    const a = introductionPairSecret(KEY);
    expect(a).toHaveLength(32);
    expect(introductionPairSecret('abcdefghjkmnpqrs').equals(a)).toBe(true);
    expect(introductionPairSecret('ABCD-EFGH-JKMN-PQRT').equals(a)).toBe(false);
  });

  it('has a fixed vector (a change of the derivation is a protocol break: this test must be changed on purpose)', () => {
    expect(introductionPairSecret(KEY).toString('hex')).toBe('ffc3697a8772e5c24ea9c5cdb91882611c50f335f80b083cdfc3e3173d04ae11');
  });

  it('refuses a malformed key with an error, never derives from garbage', () => {
    expect(() => introductionPairSecret('nope')).toThrow(/introduction key/);
  });
});

describe('minutes of the window', () => {
  it('defaults to 10, accepts 1 to 15, refuses the rest with the bounds', () => {
    expect(introductionMinutes(undefined)).toEqual({ ok: true, minutes: INTRODUCTION_DEFAULT_MINUTES });
    expect(INTRODUCTION_DEFAULT_MINUTES).toBe(10);
    expect(INTRODUCTION_MAX_MINUTES).toBe(15);
    expect(introductionMinutes(15)).toEqual({ ok: true, minutes: 15 });
    for (const bad of [0, 16, -1, 1.5, Number.NaN]) {
      const r = introductionMinutes(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/1 to 15/);
    }
  });
});

describe('candidacy frame (4 KiB, same checks as the relay POST)', () => {
  it('accepts a complete frame whose key is the TLS key, and optionally the declared allow-list type', () => {
    const key = publicKey();
    const r = parseCandidacyFrame(frame(key), key);
    expect(r.ok).toBe(true);
    expect(parseCandidacyFrame(frame(key, { policyMode: 'local' }), key).ok).toBe(true);
  });

  it('refuses a key that is not the TLS key of the session (a key swapped inside the frame)', () => {
    const r = parseCandidacyFrame(frame(publicKey()), publicKey());
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.message).toMatch(/TLS/);
  });

  it('refuses unknown fields, missing fields, wrong types, a bad uuid, a bad name, a control character in the hostname, an oversized frame', () => {
    const key = publicKey();
    const cases: unknown[] = [
      frame(key, { extra: 1 }),
      { ...frame(key), name: undefined },
      frame(key, { name: 12 }),
      frame(key, { uuid: 'NOT-A-UUID' }),
      frame(key, { uuid: '3F2B8C1E-7A4D-4E6F-9B0A-1C2D3E4F5A6B' }),
      frame(key, { name: 'bad name!' }),
      frame(key, { hostname: 'a\u001b[31mb' }),
      frame(key, { policyMode: 'root' }),
      frame(key, { hostname: 'x'.repeat(5000) }),
      frame(key, { random: 'short' }),
      'text',
      null,
      [],
    ];
    for (const c of cases) expect(parseCandidacyFrame(c, key).ok, JSON.stringify(c)?.slice(0, 80)).toBe(false);
  });
});

describe('IntroductionWindow: caps, slot, expiry (T-85)', () => {
  const make = (minutes = 10) => {
    let t = 1_000_000;
    const w = new IntroductionWindow({ key: KEY, minutes, nowMs: () => t });
    return { w, advance: (ms: number) => (t += ms) };
  };

  it('is open for its minutes, then closed with the reason timeout', () => {
    const { w, advance } = make(10);
    expect(w.isOpen()).toBe(true);
    advance(10 * 60_000 - 1);
    expect(w.isOpen()).toBe(true);
    advance(1);
    expect(w.isOpen()).toBe(false);
    expect(w.closedBecause()).toBe('timeout');
  });

  it('admits an unknown key while open and refuses everything once closed', () => {
    const { w } = make();
    expect(w.admit('192.168.1.5', 'keyA').ok).toBe(true);
    w.close('closed');
    expect(w.admit('192.168.1.5', 'keyA')).toMatchObject({ ok: false, reason: 'closed' });
  });

  it('an unauthenticated key does NOT take the slot: a flood of unverified keys leaves it free', () => {
    const { w } = make();
    for (let i = 0; i < 10; i++) expect(w.admit('10.0.0.1', `flood${i}`).ok).toBe(true);
    expect(w.proofVerified('10.0.0.2', 'real')).toEqual({ ok: true });
  });

  it('one slot: once a key is verified, another key is refused, the same key may reconnect', () => {
    const { w } = make();
    expect(w.proofVerified('10.0.0.2', 'real')).toEqual({ ok: true });
    expect(w.admit('10.0.0.3', 'other')).toMatchObject({ ok: false, reason: 'slot-taken' });
    expect(w.proofVerified('10.0.0.3', 'other')).toMatchObject({ ok: false, reason: 'slot-taken' });
    expect(w.admit('10.0.0.2', 'real').ok).toBe(true);
    expect(w.proofVerified('10.0.0.2', 'real')).toEqual({ ok: true });
  });

  it('3 failed proofs from one address block that address (and only it)', () => {
    const { w } = make();
    for (let i = 0; i < INTRODUCTION_FAILURES_PER_ADDRESS; i++) {
      expect(w.admit('10.0.0.9', 'k').ok).toBe(true);
      w.proofFailed('10.0.0.9');
    }
    expect(w.admit('10.0.0.9', 'k')).toMatchObject({ ok: false, reason: 'address-blocked' });
    expect(w.admit('10.0.0.10', 'k').ok).toBe(true);
    expect(w.isOpen()).toBe(true);
  });

  it('20 failures in total close the window and say so', () => {
    const { w } = make();
    let last;
    for (let i = 0; i < INTRODUCTION_FAILURES_TOTAL; i++) last = w.proofFailed(`10.0.${Math.floor(i / 2)}.1`);
    expect(last).toMatchObject({ closed: true });
    expect(w.isOpen()).toBe(false);
    expect(w.closedBecause()).toBe('failure-cap');
  });

  it('a decision closes the window; closing twice keeps the first reason', () => {
    const { w } = make();
    w.close('decided');
    w.close('closed');
    expect(w.closedBecause()).toBe('decided');
  });

  it('never exposes the key in a refusal or a status (no accidental leak)', () => {
    const { w } = make();
    expect(JSON.stringify(w.status())).not.toMatch(/ABCD|EFGH/);
    w.close('closed');
    expect(JSON.stringify(w.admit('1.1.1.1', 'k'))).not.toMatch(/ABCD|EFGH/);
  });
});
