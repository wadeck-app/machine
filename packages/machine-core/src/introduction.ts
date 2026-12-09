import { hkdfSync, randomBytes } from 'node:crypto';
import { reviewCandidacy } from './candidacyReview.js';
import { POLICY_MODES, type PolicyMode } from './policy.js';

// Relay-free enrollment (relay-free.md section 3, decisions 145 to 149): pure parts, no I/O. The introduction key, the secret derived from it, the
// candidacy frame a stranger may send, and the window with its caps. The transport and the daemon call these; nothing here knows a socket or a file.

/** HKDF `info` of the guest pair secret. A change breaks every window open on another version: the vector test says so. */
export const INTRODUCTION_DOMAIN = 'machine/introduction/v1';
export const INTRODUCTION_DEFAULT_MINUTES = 10;
export const INTRODUCTION_MAX_MINUTES = 15;
/** A guest sends nothing but the 33-byte proof within this time, or the connection is destroyed. */
export const INTRODUCTION_PROOF_TIMEOUT_MS = 3000;
export const INTRODUCTION_FAILURES_PER_ADDRESS = 3;
export const INTRODUCTION_FAILURES_TOTAL = 20;
/** The `candidacy` frame, and any frame of a guest session, is at most this long (the relay POST is smaller). */
export const CANDIDACY_FRAME_MAX_BYTES = 4096;

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const KEY_CHARS = 16;
const HOW_TO_GET_ONE = 'run `machine admin invite` on a machine that already belongs to the network: it prints a new key (80 bits, 4 groups of 4 characters)';

/** 80 random bits as 4 groups of 4 Crockford base32 characters, `XXXX-XXXX-XXXX-XXXX`. */
export function newIntroductionKey(random: (n: number) => Buffer = randomBytes): string {
  const bytes = random(10);
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let out = '';
  for (let i = KEY_CHARS - 1; i >= 0; i--) out += ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)];
  return [0, 4, 8, 12].map((i) => out.slice(i, i + 4)).join('-');
}

export type IntroductionKeyParse = { ok: true; key: string } | { ok: false; message: string };

/**
 * What a human typed, as the canonical key. Case, spaces and dashes are ignored; Crockford look-alikes are read as the character they stand for (O as 0, I and L as 1).
 * The refusal never repeats the text: it may be a near miss of a real key.
 */
export function parseIntroductionKey(text: string): IntroductionKeyParse {
  const chars = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (chars.length !== KEY_CHARS) {
    return { ok: false, message: `the introduction key has 16 characters (4 groups of 4); ${chars.length === 0 ? 'nothing was typed' : `${chars.length} were typed`}. Type it again exactly as the other machine shows it, or ${HOW_TO_GET_ONE}` };
  }
  for (const c of chars) {
    if (!ALPHABET.includes(c)) {
      return { ok: false, message: `the introduction key contains a character that is not allowed (letters and digits only, without U). Type it again exactly as the other machine shows it, or ${HOW_TO_GET_ONE}` };
    }
  }
  return { ok: true, key: [0, 4, 8, 12].map((i) => chars.slice(i, i + 4)).join('-') };
}

function keyBytes(key: string): Buffer {
  const parsed = parseIntroductionKey(key);
  if (!parsed.ok) throw new Error(`not an introduction key: ${parsed.message}`);
  let bits = 0n;
  for (const c of parsed.key.replace(/-/g, '')) bits = (bits << 5n) | BigInt(ALPHABET.indexOf(c));
  const out = Buffer.alloc(10);
  for (let i = 9; i >= 0; i--) {
    out[i] = Number(bits & 0xffn);
    bits >>= 8n;
  }
  return out;
}

/** The pair secret of the guest channel: `HKDF-SHA256(key, "machine/introduction/v1")`, 32 bytes. The existing pair proof (HMAC over the TLS exporter) runs with it unchanged. */
export function introductionPairSecret(key: string): Buffer {
  return Buffer.from(hkdfSync('sha256', keyBytes(key), Buffer.alloc(0), INTRODUCTION_DOMAIN, 32));
}

export type MinutesResult = { ok: true; minutes: number } | { ok: false; message: string };

export function introductionMinutes(requested: number | undefined): MinutesResult {
  if (requested === undefined) return { ok: true, minutes: INTRODUCTION_DEFAULT_MINUTES };
  if (!Number.isInteger(requested) || requested < 1 || requested > INTRODUCTION_MAX_MINUTES) {
    return { ok: false, message: `--minutes must be a whole number from 1 to ${INTRODUCTION_MAX_MINUTES} (default ${INTRODUCTION_DEFAULT_MINUTES}), got ${Number.isNaN(requested) ? 'something that is not a number' : requested}: the window stays open that long for a stranger to knock, keep it short` };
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
export type AdmitRefusal = 'closed' | 'address-blocked' | 'slot-taken';

export type AdmitResult = { ok: true } | { ok: false; reason: AdmitRefusal };

export interface IntroductionStatus {
  open: boolean;
  /** Epoch milliseconds of the end; the key is never part of a status. */
  expiresAtMs: number;
  /** Why the window is not open any more. */
  closedBecause?: WindowCloseReason;
  failures: number;
}

/**
 * The window a human opens on a machine of the network (relay-free.md 3.2), memory only. It owns the secret, the clock, the failure caps and the single slot.
 * It decides nothing about the network: the key it guards creates no right (hard rule 4), it only authenticates a channel.
 */
export class IntroductionWindow {
  private readonly secret: Buffer;
  private readonly expiresAtMs: number;
  private reason: WindowCloseReason | undefined;
  private slotKey: string | undefined;
  private total = 0;
  private readonly perAddress = new Map<string, number>();

  constructor(private readonly options: { key: string; minutes: number; nowMs: () => number }) {
    this.secret = introductionPairSecret(options.key);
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
    if ((this.perAddress.get(address) ?? 0) >= INTRODUCTION_FAILURES_PER_ADDRESS) return { ok: false, reason: 'address-blocked' };
    if (this.slotKey !== undefined && this.slotKey !== clientKey) return { ok: false, reason: 'slot-taken' };
    return { ok: true };
  }

  /** The proof did not verify (wrong key, late, too long): counted per address and in total; the 20th closes the window. */
  proofFailed(address: string): { total: number; addressBlocked: boolean; closed: boolean } {
    this.expire();
    this.total += 1;
    const forAddress = (this.perAddress.get(address) ?? 0) + 1;
    this.perAddress.set(address, forAddress);
    const closed = this.total >= INTRODUCTION_FAILURES_TOTAL && this.reason === undefined;
    if (closed) this.reason = 'failure-cap';
    return { total: this.total, addressBlocked: forAddress >= INTRODUCTION_FAILURES_PER_ADDRESS, closed };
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
