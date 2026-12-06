import { canonicalize, type Json } from './canonical.js';
import { LEGACY_DOCUMENT_BYTES, MAX_DOCUMENT_BYTES } from './document.js';
import type { PolicyBody } from './policy.js';

// Size of a policy once it is a sealed document (deny-list.md, section 6, DL-13). No I/O, no key: the estimate is arithmetic on the shape of the
// document (`buildDocument`), checked in the tests against the real builder. The real cap is applied by `buildDocument`; this tells the person BEFORE the passphrase.

/** The warning starts at this share of the cap. */
export const SIZE_WARNING_PERCENT = 80;

// Sealed value: base64url (unpadded) of version(1) + ephemeral key(32) + nonce(12) + ciphertext + tag(16) (`seal.ts`).
const SEAL_FIXED_BYTES = 1 + 32 + 12 + 16;
// Ed25519 signature, unpadded base64url.
const SIGNATURE_CHARS = 86;
// Fields of the envelope that vary in length: UUID of the addressee (36), id (22), epoch seconds (10 digits each).
const UUID_CHARS = 36;
const ID_CHARS = 22;
const SECONDS_DIGITS = 10;

/** Bytes of the sealed policy document the admin would send for this body: an upper bound, within a few bytes of the real size. */
export function sealedSizeEstimate(body: PolicyBody): number {
  const clear = Buffer.byteLength(canonicalize({ body, signature: 'x'.repeat(SIGNATURE_CHARS) } as unknown as Json), 'utf8');
  const sealedChars = Math.ceil(((SEAL_FIXED_BYTES + clear) * 4) / 3);
  const envelope = {
    body: {
      v: 2,
      kind: 'policy',
      to: 'x'.repeat(UUID_CHARS),
      id: 'x'.repeat(ID_CHARS),
      issuedAt: 10 ** (SECONDS_DIGITS - 1),
      expiresAt: 10 ** (SECONDS_DIGITS - 1),
      payload: { sealed: 'x'.repeat(sealedChars) },
    },
    signature: 'x'.repeat(SIGNATURE_CHARS),
  };
  return Buffer.byteLength(JSON.stringify(envelope), 'utf8');
}

export interface PolicySize {
  /** Estimated sealed bytes. */
  bytes: number;
  /** MAX_DOCUMENT_BYTES. */
  limit: number;
  /** Rounded share of the cap. */
  percent: number;
  /** From SIZE_WARNING_PERCENT of the cap (and not over). */
  warn: boolean;
  /** Above the cap: no document can be built. */
  over: boolean;
  /** `policy size: 11.6 of 16 KiB sealed (71 percent)`, printed at every signing. */
  line: string;
  /** Present when `warn`: what to do. */
  warning?: string;
  /** Present when the sealed policy is over the old 16 KiB cap and fits: a target on an older build refuses it. */
  olderBuildsNote?: string;
  /** Present when `over`: replaces the generic text of `buildDocument` for a policy. */
  error?: string;
}

/** The size line, the warning and the refusal text of a policy for `machineName`. */
export function checkPolicySize(body: PolicyBody, machineName: string): PolicySize {
  const bytes = sealedSizeEstimate(body);
  const limit = MAX_DOCUMENT_BYTES;
  const percent = Math.round((bytes / limit) * 100);
  const over = bytes > limit;
  const warn = !over && bytes * 100 >= limit * SIZE_WARNING_PERCENT;
  const line = `policy size: ${(bytes / 1024).toFixed(1)} of ${limit / 1024} KiB sealed (${percent} percent)`;
  const fix = `remove entries (machine admin allow ${machineName} --list shows them) or drop the reasons of blocks`;
  return {
    bytes,
    limit,
    percent,
    warn,
    over,
    line,
    ...(warn ? { warning: `[warn] the policy for ${machineName} is at ${percent} percent of the ${limit} bytes a sealed document may hold (warning from ${SIZE_WARNING_PERCENT} percent): remove allow entries (machine admin allow ${machineName} --list shows them) or shorten the reasons of blocks before it no longer fits` } : {}),
    ...(!over && bytes > LEGACY_DOCUMENT_BYTES ? { olderBuildsNote: `[info] this policy is ${(bytes / 1024).toFixed(1)} KiB sealed: a machine on an older build (limit 16 KiB) refuses it as too-large; run \`machine cli update\` there` } : {}),
    ...(over ? { error: `the policy for ${machineName} is ${bytes} bytes sealed, the limit is ${limit}: ${fix}` } : {}),
  };
}
