import { hkdfSync, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, newCandidacyRandom } from './index.js';
import {
  INTRODUCTION_DEFAULT_MINUTES,
  INTRODUCTION_DOMAIN,
  INTRODUCTION_KDF,
  INTRODUCTION_FAILURES_TOTAL,
  INTRODUCTION_MAX_MINUTES,
  IntroductionWindow,
  introductionMinutes,
  introductionPairSecret,
  newIntroductionPin,
  parseCandidacyFrame,
  parseIntroductionPin,
} from './introduction.js';

const PIN = '0427';
const publicKey = (): string => generateSigningKeyPair().publicKey;
const frame = (key: string, extra: Record<string, unknown> = {}) => ({ type: 'candidacy', name: 'laptop', hostname: 'laptop.lan', identityPublicKey: key, random: newCandidacyRandom(), uuid: '3f2b8c1e-7a4d-4e6f-9b0a-1c2d3e4f5a6b', ...extra });

describe('introduction PIN (relay-free.md 3.1, T-86)', () => {
  // A scripted CSPRNG: the 2 bytes of each draw, in order.
  const scripted = (...draws: number[]) => {
    const queue = [...draws];
    return (n: number): Buffer => {
      if (n !== 2) throw new Error(`expected a 2-byte draw, got ${n}`);
      const v = queue.shift();
      if (v === undefined) throw new Error('the scripted random ran out');
      return Buffer.from([v >> 8, v & 255]);
    };
  };

  it('is exactly 4 decimal digits, leading zeros kept', () => {
    expect(newIntroductionPin(scripted(0))).toBe('0000');
    expect(newIntroductionPin(scripted(7))).toBe('0007');
    expect(newIntroductionPin(scripted(420))).toBe('0420');
    expect(newIntroductionPin(scripted(9999))).toBe('9999');
    for (let i = 0; i < 200; i++) expect(newIntroductionPin()).toMatch(/^\d{4}$/);
  });

  it('is uniform: a draw of the biased tail (60000 to 65535) is thrown away, not folded onto 0000 to 5535', () => {
    expect(newIntroductionPin(scripted(59_999))).toBe('9999');
    expect(newIntroductionPin(scripted(60_000, 65_535, 1234))).toBe('1234');
  });

  it('fails loudly when the random source only ever gives biased draws', () => {
    expect(() => newIntroductionPin(() => Buffer.from([0xff, 0xff]))).toThrow(/random/);
  });

  it('uses every digit about equally often (each of the 4 positions, 4000 PINs)', () => {
    const counts = Array.from({ length: 4 }, () => new Array<number>(10).fill(0));
    for (let i = 0; i < 4000; i++) {
      const pin = newIntroductionPin();
      for (let p = 0; p < 4; p++) counts[p]![Number(pin[p])]! += 1;
    }
    // expected 400 per digit and position (standard deviation 19): 5 deviations of room
    for (const position of counts) for (const n of position) expect(n).toBeGreaterThan(300);
    for (const position of counts) for (const n of position) expect(n).toBeLessThan(500);
  });

  it('parses what a human types: 4 digits, surrounding spaces ignored, leading zeros kept', () => {
    expect(parseIntroductionPin('0427')).toEqual({ ok: true, pin: '0427' });
    expect(parseIntroductionPin('  9031\n')).toEqual({ ok: true, pin: '9031' });
  });

  it('refuses a wrong length, a non-digit, an empty text, each with the fix, never repeating what was typed', () => {
    for (const bad of ['', '123', '12345', '12a4', '12 34', '1-234', '\u0661\u0662\u0663\u0664']) {
      const r = parseIntroductionPin(bad);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) {
        expect(r.message).toMatch(/4 digits/);
        expect(r.message).toMatch(/machine admin invite/);
        if (bad.length > 0) expect(r.message).not.toContain(bad.trim());
      }
    }
  });
});

describe('pair secret derivation (domain machine/introduction/v3, scrypt-stretched PIN)', () => {
  // Cheap parameters for the many checks below; the real constant has its own test.
  const CHEAP = { N: 1024, r: 8, p: 1 };

  it('is 32 bytes, deterministic, the same for every spelling of the PIN, and different for another PIN', () => {
    const a = introductionPairSecret(PIN, CHEAP);
    expect(a).toHaveLength(32);
    expect(introductionPairSecret(' 0427 ', CHEAP).equals(a)).toBe(true);
    expect(introductionPairSecret('0428', CHEAP).equals(a)).toBe(false);
    expect(introductionPairSecret('4270', CHEAP).equals(a)).toBe(false);
  });

  it('is the documented formula: HKDF-SHA256(scrypt(PIN, salt = domain), info = domain), domain machine/introduction/v3', () => {
    expect(INTRODUCTION_DOMAIN).toBe('machine/introduction/v3');
    const stretched = scryptSync(Buffer.from(PIN, 'ascii'), Buffer.from(INTRODUCTION_DOMAIN), 32, { N: CHEAP.N, r: CHEAP.r, p: CHEAP.p, maxmem: 256 * 1024 * 1024 });
    const expected = Buffer.from(hkdfSync('sha256', stretched, Buffer.alloc(0), INTRODUCTION_DOMAIN, 32));
    expect(introductionPairSecret(PIN, CHEAP).equals(expected)).toBe(true);
  });

  it('is NOT the unstretched HKDF of v2 (a rogue host holding one proof must pay the stretch for each of the 10,000 PINs)', () => {
    const v2 = Buffer.from(hkdfSync('sha256', Buffer.from(PIN, 'ascii'), Buffer.alloc(0), 'machine/introduction/v2', 32));
    expect(introductionPairSecret(PIN, CHEAP).equals(v2)).toBe(false);
    expect(introductionPairSecret(PIN).equals(v2)).toBe(false);
  });

  it('the one constant asks for a real stretch: memory-hard, at least 2^17 blocks of 1 KiB', () => {
    expect(INTRODUCTION_KDF.N).toBeGreaterThanOrEqual(2 ** 17);
    expect(INTRODUCTION_KDF.r).toBe(8);
  });

  it('ONE real derivation costs between 100 ms and 5 s: at least 100x margin to test the 10,000 PINs within the 10 s handshake of the joiner (single core), and not a hardship for the person', () => {
    const start = process.hrtime.bigint();
    expect(introductionPairSecret(PIN)).toHaveLength(32);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    // The measured value is part of the failure message: it is what lan-discovery.md 6.1 quotes.
    expect(ms, `one derivation took ${ms.toFixed(0)} ms`).toBeGreaterThanOrEqual(100);
    expect(ms, `one derivation took ${ms.toFixed(0)} ms`).toBeLessThanOrEqual(5000);
  });

  it('refuses a malformed PIN with an error, never derives from garbage', () => {
    expect(() => introductionPairSecret('nope', CHEAP)).toThrow(/PIN/);
  });
});

describe('minutes of the window', () => {
  it('defaults to 15 (the longest), accepts 1 to 15 (--minutes only shortens it), refuses the rest with the bounds', () => {
    expect(introductionMinutes(undefined)).toEqual({ ok: true, minutes: INTRODUCTION_DEFAULT_MINUTES });
    expect(INTRODUCTION_DEFAULT_MINUTES).toBe(15);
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
  const make = (minutes = 15) => {
    let t = 1_000_000;
    const w = new IntroductionWindow({ pin: PIN, minutes, nowMs: () => t, kdf: { N: 1024, r: 8, p: 1 } });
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

  it('3 wrong proofs in total close the window, whatever the addresses, and say so', () => {
    expect(INTRODUCTION_FAILURES_TOTAL).toBe(3);
    const { w } = make();
    expect(w.proofFailed()).toMatchObject({ total: 1, closed: false });
    expect(w.proofFailed()).toMatchObject({ total: 2, closed: false });
    expect(w.isOpen()).toBe(true);
    expect(w.proofFailed()).toMatchObject({ total: 3, closed: true });
    expect(w.isOpen()).toBe(false);
    expect(w.closedBecause()).toBe('failure-cap');
  });

  it('after the 3rd wrong proof even the RIGHT PIN is refused (admitted, verified, slot): the window is closed', () => {
    const { w } = make();
    for (let i = 0; i < 3; i++) w.proofFailed();
    expect(w.admit('10.0.9.9', 'real')).toMatchObject({ ok: false, reason: 'closed' });
    expect(w.proofVerified('10.0.9.9', 'real')).toMatchObject({ ok: false, reason: 'closed' });
    expect(w.status()).toMatchObject({ open: false, closedBecause: 'failure-cap', failures: 3 });
  });

  it('2 wrong proofs then the right one: still open, the guest holds the slot', () => {
    const { w } = make();
    w.proofFailed();
    w.proofFailed();
    expect(w.proofVerified('10.0.0.3', 'real')).toEqual({ ok: true });
    expect(w.isOpen()).toBe(true);
  });

  it('single use: after a first guest verified, a second guest with the right PIN is refused', () => {
    const { w } = make();
    expect(w.proofVerified('10.0.0.2', 'first')).toEqual({ ok: true });
    expect(w.admit('10.0.0.3', 'second')).toMatchObject({ ok: false, reason: 'slot-taken' });
    expect(w.proofVerified('10.0.0.3', 'second')).toMatchObject({ ok: false, reason: 'slot-taken' });
    w.close('decided');
    expect(w.proofVerified('10.0.0.3', 'second')).toMatchObject({ ok: false, reason: 'closed' });
  });

  it('a decision closes the window; closing twice keeps the first reason', () => {
    const { w } = make();
    w.close('decided');
    w.close('closed');
    expect(w.closedBecause()).toBe('decided');
  });

  it('never exposes the PIN in a refusal or a status (no accidental leak)', () => {
    const { w } = make();
    expect(JSON.stringify(w.status())).not.toContain(PIN);
    w.close('closed');
    expect(JSON.stringify(w.admit('1.1.1.1', 'k'))).not.toContain(PIN);
    expect(JSON.stringify(w.proofFailed())).not.toContain(PIN);
  });
});
