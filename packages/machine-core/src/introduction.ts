import { hkdfSync, randomBytes, scryptSync } from 'node:crypto';
import { reviewCandidacy } from './candidacyReview.js';
import { POLICY_MODES, type PolicyMode } from './policy.js';

// Relay-free enrollment (relay-free.md section 3, decisions 145 to 149): pure parts, no I/O. The introduction PIN, the secret derived from it, the
// candidacy frame a stranger may send, and the window with its caps. The transport and the daemon call these; nothing here knows a socket or a file.

/** Salt and HKDF `info` of the guest pair secret. A change breaks every window open on another version: the formula test says so. v2: the secret is a 4-digit PIN (v1 was an 80-bit key). v3 (decision 185, security review): the PIN is stretched with scrypt, so that a host that is not the introducer and holds one proof pays the stretch for each of the 10,000 PINs. */
export const INTRODUCTION_DOMAIN = 'machine/introduction/v3';

export interface IntroductionKdf {
  N: number;
  r: number;
  p: number;
}
/** The one place of the stretch parameters (about 1.0 s and 256 MiB per derivation, MEASURED once on the development machine (Node 24, Windows 10: 1016 ms), see lan-discovery.md 6.1). A derivation happens once per window on the host and once per join on the guest. */
export const INTRODUCTION_KDF: IntroductionKdf = { N: 2 ** 18, r: 8, p: 3 };
const KDF_MAXMEM = 512 * 1024 * 1024;
export const INTRODUCTION_DEFAULT_MINUTES = 15;
export const INTRODUCTION_MAX_MINUTES = 15;
/**
 * How long a guest connection may stay open with NOT ONE proof byte sent (decision #396): the joiner reads the key the host really presented, shows its fingerprint, and the human compares it
 * before typing the PIN. The host closes at min(this, remaining time of the window); the joiner's PIN prompt waits at most this long too. Nothing but the 33-byte proof is accepted after it.
 */
export const INTRODUCTION_FIRST_PROOF_WAIT_MS = 5 * 60_000;
/** Wrong proofs the window survives: the 3rd closes it (a PIN has 4 digits, so 3 guesses are all a stranger gets). */
export const INTRODUCTION_FAILURES_TOTAL = 3;
/** The `candidacy` frame, and any frame of a guest session, is at most this long (the relay POST is smaller). */
export const CANDIDACY_FRAME_MAX_BYTES = 4096;

const PIN_DIGITS = 4;
/** The largest multiple of 10000 that fits 16 bits: a draw from there up is thrown away, so every PIN has exactly the same chance (no modulo bias). */
const PIN_DRAW_LIMIT = 60_000;
const PIN_MAX_DRAWS = 256;
const HOW_TO_GET_ONE = 'run `machine admin invite` on a machine that already belongs to the network: it shows a new PIN (4 digits)';

/** 4 decimal digits from a CSPRNG, uniform over 0000 to 9999, leading zeros kept (rejection sampling on 16-bit draws). */
export function newIntroductionPin(random: (n: number) => Buffer = randomBytes): string {
  for (let i = 0; i < PIN_MAX_DRAWS; i++) {
    const draw = random(2);
    if (draw.length !== 2) throw new Error(`the random source gave ${draw.length} bytes instead of 2: no PIN was made`);
    const value = draw.readUInt16BE(0);
    if (value < PIN_DRAW_LIMIT) return String(value % 10_000).padStart(PIN_DIGITS, '0');
  }
  throw new Error(`the random source gave ${PIN_MAX_DRAWS} unusable draws in a row: it is not random, no PIN was made`);
}

export type IntroductionPinParse = { ok: true; pin: string } | { ok: false; message: string };

/**
 * What a human typed, as the canonical PIN: exactly 4 ASCII digits, surrounding white space ignored.
 * The refusal never repeats the text: it may be a near miss of a real PIN.
 */
export function parseIntroductionPin(text: string): IntroductionPinParse {
  const typed = text.trim();
  if (!/^[0-9]{4}$/.test(typed)) {
    return { ok: false, message: `the PIN has exactly 4 digits and nothing else; ${typed.length === 0 ? 'nothing was typed' : 'what was typed is not that'}. Type it again exactly as the other machine shows it, or ${HOW_TO_GET_ONE}` };
  }
  return { ok: true, pin: typed };
}

/**
 * The pair secret of the guest channel: `HKDF-SHA256(scrypt(PIN, salt = domain), info = domain)`, 32 bytes, domain `machine/introduction/v3`. The existing pair proof (HMAC over the TLS exporter) runs with it unchanged.
 * `kdf` is for tests only (a cheap stretch); production code never passes it. It blocks the caller for about a second.
 */
export function introductionPairSecret(pin: string, kdf: IntroductionKdf = INTRODUCTION_KDF): Buffer {
  const parsed = parseIntroductionPin(pin);
  if (!parsed.ok) throw new Error(`not an introduction PIN: ${parsed.message}`);
  const stretched = scryptSync(Buffer.from(parsed.pin, 'ascii'), Buffer.from(INTRODUCTION_DOMAIN), 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: KDF_MAXMEM });
  return Buffer.from(hkdfSync('sha256', stretched, Buffer.alloc(0), INTRODUCTION_DOMAIN, 32));
}

export type MinutesResult = { ok: true; minutes: number } | { ok: false; message: string };

export function introductionMinutes(requested: number | undefined): MinutesResult {
  if (requested === undefined) return { ok: true, minutes: INTRODUCTION_DEFAULT_MINUTES };
  if (!Number.isInteger(requested) || requested < 1 || requested > INTRODUCTION_MAX_MINUTES) {
    return { ok: false, message: `--minutes must be a whole number from 1 to ${INTRODUCTION_MAX_MINUTES} (default ${INTRODUCTION_DEFAULT_MINUTES}, the longest a PIN lives; --minutes can only shorten it), got ${Number.isNaN(requested) ? 'something that is not a number' : requested}: the window stays open that long for a stranger to knock, keep it short` };
  }
  return { ok: true, minutes: requested };
}

// ---- the candidacy frame ----

export interface CandidacyFrame {
  type: 'candidacy';
  name: string;
  hostname: string;
  identityPublicKey: string;
  random: string;
  uuid: string;
  /** The allow-list type the candidate says it will follow (decision 135): an intent, shown and never trusted. */
  policyMode?: PolicyMode;
}

export type CandidacyFrameParse = { ok: true; frame: CandidacyFrame } | { ok: false; message: string };

const FRAME_FIELDS = new Set(['type', 'name', 'hostname', 'identityPublicKey', 'random', 'uuid', 'policyMode']);

/**
 * The first and only frame a guest may send (the candidacy POST of the relay, as a frame): at most 4 KiB, exactly these fields, the same checks as `reviewCandidacy`
 * (name, key, random, uuid), and `identityPublicKey` equal to the key the TLS session proved (`tlsPublicKey`): a candidacy cannot name a key the guest does not hold.
 * Every message names the cause and what the candidate should do; none repeats the text it refuses.
 */
export function parseCandidacyFrame(raw: unknown, tlsPublicKey: string): CandidacyFrameParse {
  const refuse = (message: string): CandidacyFrameParse => ({ ok: false, message });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return refuse('the candidacy is not an object: the candidate runs an incompatible version of machine');
  if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > CANDIDACY_FRAME_MAX_BYTES) return refuse(`the candidacy is larger than ${CANDIDACY_FRAME_MAX_BYTES} bytes: refused, run \`machine join\` again from an up to date machine`);
  const o = raw as Record<string, unknown>;
  for (const field of Object.keys(o)) {
    if (!FRAME_FIELDS.has(field)) return refuse('the candidacy has a field this machine does not know: the candidate runs another version of machine, update both and join again');
  }
  if (o['type'] !== 'candidacy') return refuse('the first message of a guest must be a candidacy: nothing else is accepted from a machine that is not yet part of the network');
  for (const field of ['name', 'hostname', 'identityPublicKey', 'random', 'uuid'] as const) {
    if (typeof o[field] !== 'string' || (o[field] as string).length === 0) return refuse(`the candidacy has no usable "${field}" (a text is expected): run \`machine join\` again on the candidate`);
  }
  const hostname = o['hostname'] as string;
  if (hostname.length > 64 || /[^\x20-\x7e]/.test(hostname)) return refuse('the candidacy hostname is longer than 64 characters or not printable ASCII: run `machine join` again on the candidate');
  if (o['policyMode'] !== undefined && !(typeof o['policyMode'] === 'string' && (POLICY_MODES as readonly string[]).includes(o['policyMode']))) return refuse('the candidacy declares an allow-list type that is neither "admin" nor "local": run `machine join` again on the candidate');
  // The very checks of the relay candidacy (name rules, key syntax, random, lower-case uuid). The dates and the id are the ones of this machine, so they are valid by construction.
  const review = reviewCandidacy({ id: 'frame', name: o['name'], hostname, identityPublicKey: o['identityPublicKey'], random: o['random'], uuid: o['uuid'], createdAt: 1, expiresAt: Number.MAX_SAFE_INTEGER }, 0);
  const problem = review.problems[0];
  if (problem !== undefined) {
    const what = problem.kind === 'bad-name' ? `the name is refused (${problem.detail})` : problem.kind === 'bad-key' ? 'the key is not an Ed25519 public key' : problem.kind === 'code-uncomputable' ? 'the key or the random has the wrong size' : problem.kind === 'uuid-invalid' ? 'the uuid is not a lower-case v4 uuid' : `the field ${'field' in problem ? problem.field : problem.kind} is not usable`;
    return refuse(`the candidacy is refused: ${what}. Run \`machine join\` again on the candidate (it builds a new one)`);
  }
  if (o['identityPublicKey'] !== tlsPublicKey) return refuse('the candidacy names a key that is not the one of the TLS session it came over: refused (a candidate can only introduce the key it holds). Run `machine join` again on the candidate');
  return {
    ok: true,
    frame: {
      type: 'candidacy',
      name: o['name'] as string,
      hostname,
      identityPublicKey: o['identityPublicKey'] as string,
      random: o['random'] as string,
      uuid: o['uuid'] as string,
      ...(o['policyMode'] !== undefined ? { policyMode: o['policyMode'] as PolicyMode } : {}),
    },
  };
}

// ---- the window ----

export type WindowCloseReason = 'decided' | 'closed' | 'timeout' | 'failure-cap' | 'stopped';
export type AdmitRefusal = 'closed' | 'slot-taken';

export type AdmitResult = { ok: true } | { ok: false; reason: AdmitRefusal };

export interface IntroductionStatus {
  open: boolean;
  /** Epoch milliseconds of the end; the PIN is never part of a status. */
  expiresAtMs: number;
  /** Why the window is not open any more. */
  closedBecause?: WindowCloseReason;
  failures: number;
}

/**
 * The window a human opens on a machine of the network (relay-free.md 3.2), memory only. It owns the secret, the clock, the failure caps and the single slot.
 * It decides nothing about the network: the PIN it guards creates no right (hard rule 4), it only authenticates a channel.
 */
export class IntroductionWindow {
  private readonly secret: Buffer;
  private readonly expiresAtMs: number;
  private reason: WindowCloseReason | undefined;
  private slotKey: string | undefined;
  private total = 0;

  constructor(private readonly options: { pin: string; minutes: number; nowMs: () => number; /** Tests only. */ kdf?: IntroductionKdf }) {
    this.secret = introductionPairSecret(options.pin, options.kdf);
    this.expiresAtMs = options.nowMs() + options.minutes * 60_000;
  }

  /** The guest pair secret. Called by the daemon when it builds the proof check; never logged. */
  pairSecret(): Buffer {
    return Buffer.from(this.secret);
  }

  isOpen(): boolean {
    this.expire();
    return this.reason === undefined;
  }

  closedBecause(): WindowCloseReason | undefined {
    this.expire();
    return this.reason;
  }

  close(reason: WindowCloseReason): void {
    this.expire();
    this.reason ??= reason;
  }

  status(): IntroductionStatus {
    this.expire();
    return { open: this.reason === undefined, expiresAtMs: this.expiresAtMs, ...(this.reason !== undefined ? { closedBecause: this.reason } : {}), failures: this.total };
  }

  /** Before the proof: may this unknown key knock from this address? It holds nothing yet: only a VERIFIED key takes the slot. */
  admit(address: string, clientKey: string): AdmitResult {
    this.expire();
    if (this.reason !== undefined) return { ok: false, reason: 'closed' };
    if (this.slotKey !== undefined && this.slotKey !== clientKey) return { ok: false, reason: 'slot-taken' };
    return { ok: true };
  }

  /** The proof did not verify (wrong PIN, late, too long): counted in total; the 3rd closes the window. */
  proofFailed(): { total: number; closed: boolean } {
    this.expire();
    this.total += 1;
    const closed = this.total >= INTRODUCTION_FAILURES_TOTAL && this.reason === undefined;
    if (closed) this.reason = 'failure-cap';
    return { total: this.total, closed };
  }

  /** The proof verified: this key holds the slot (the same key may come back, another one is refused until the window closes). */
  proofVerified(address: string, clientKey: string): AdmitResult {
    const admitted = this.admit(address, clientKey);
    if (!admitted.ok) return admitted;
    this.slotKey = clientKey;
    return { ok: true };
  }

  private expire(): void {
    if (this.reason === undefined && this.options.nowMs() >= this.expiresAtMs) this.reason = 'timeout';
  }
}
