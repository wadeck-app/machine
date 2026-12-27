import { checkHint, checkPassphrase, decryptAdminKey, encryptAdminKey, MAX_ITERATIONS, MIN_ITERATIONS, PASSPHRASE_RECOMMENDED_LENGTH, passphraseAdvice, type AdminKeyEnvelope, type PassphraseCheck } from './adminKey.js';

// WP7 of admin-key-distribution.md (decision 177, D-keyfile-reencrypt, OQ-2 option b): a copy of the admin key file outlives the machine it leaves for, so it
// keeps the cost it had when it left (T-131). Before the FIRST copy leaves, the holder re-encrypts the file: more PBKDF2 iterations and a warning (never a
// refusal, user decision 2026-12-22) for a passphrase under 20 characters. Pure: no file, no prompt.

/**
 * PBKDF2 iterations of a file that may be copied to another machine. STARTING VALUE, NOT FINAL: 4 times the old minimum (600000). The final number is to be
 * fixed from ONE timed unlock on the slowest machine (`machine admin key measure` prints it); change this constant only after that measure. Every copy already
 * delivered keeps the cost it had, so raising it later protects only new copies.
 */
export const SHARED_COPY_ITERATIONS = 2_400_000;

/** The length advised for a file that is copied (a warning below it, never a refusal: user decision 2026-12-22, MACH-138; the general minimum of `checkPassphrase` stays). */
export const SHARED_PASSPHRASE_ADVISED_LENGTH = PASSPHRASE_RECOMMENDED_LENGTH;

/** The fix every refusal of a weak file names. */
export const REENCRYPT_COMMAND = 'machine admin key reencrypt';

/** The general rules of `checkPassphrase` (12 characters, 6 distinct): a shared file accepts any passphrase that passes them. */
export function checkSharedPassphrase(passphrase: string): PassphraseCheck {
  return checkPassphrase(passphrase, 'type a longer one');
}

/** The one loud warning for a passphrase under `SHARED_PASSPHRASE_ADVISED_LENGTH` on a file that is copied; undefined when it is long enough. Never a refusal. */
export function sharedPassphraseWarning(passphrase: string): string | undefined {
  if (passphraseAdvice(passphrase) === undefined) {
    return undefined;
  }
  const length = Array.from(passphrase.normalize('NFKC')).length;
  return `this passphrase has ${length} characters: anyone who steals one copy of the file can guess it offline, and the iteration count only slows that down. ${SHARED_PASSPHRASE_ADVISED_LENGTH} or more characters, or a generated passphrase (\`machine admin init --generate\` makes one), is much safer`;
}

/** Why this file may not be copied yet (its iterations are under the target), with the fix; undefined when it may. Reads the header only. */
export function sharedCopyProblem(envelope: AdminKeyEnvelope, minimum: number = SHARED_COPY_ITERATIONS): string | undefined {
  const iterations = envelope.kdf?.iterations;
  if (typeof iterations === 'number' && iterations >= minimum) {
    return undefined;
  }
  return `the admin key file uses ${String(iterations)} KDF iterations and a copy needs at least ${minimum}: a copy keeps the cost it has when it leaves. Run \`${REENCRYPT_COMMAND}\` on this machine first (it asks the current passphrase, then the new one: the same one may be kept)`;
}

export interface ReencryptOptions {
  /** Default `SHARED_COPY_ITERATIONS`. Between `MIN_ITERATIONS` and `MAX_ITERATIONS`, the bounds the unlock reads. */
  iterations?: number;
  /** Undefined: keep the hint of the file. A text: replace it. `null`: drop it. */
  hint?: string | null;
}

/**
 * The same admin key under a new passphrase and a new iteration count (new salt and iv). Throws, producing nothing, when the old passphrase is wrong, the new one
 * is too short, the hint gives the new passphrase away or the iterations are out of bounds. The result is opened once with the new passphrase before it is
 * returned: a file that cannot be unlocked is never handed to the caller. No message carries a passphrase.
 */
export function reencryptAdminKey(envelope: AdminKeyEnvelope, oldPassphrase: string, newPassphrase: string, options: ReencryptOptions = {}): AdminKeyEnvelope {
  const iterations = options.iterations ?? SHARED_COPY_ITERATIONS;
  if (!Number.isSafeInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    throw new Error(`admin key: iterations must be between ${MIN_ITERATIONS} and ${MAX_ITERATIONS} (got ${String(iterations)})`);
  }
  const strong = checkSharedPassphrase(newPassphrase);
  if (!strong.ok) {
    throw new Error(`admin key: ${strong.message}`);
  }
  const hint = options.hint === undefined ? envelope.hint : options.hint === null ? undefined : options.hint.trim();
  if (hint !== undefined) {
    const check = checkHint(hint, newPassphrase);
    if (!check.ok) {
      throw new Error(`admin key: ${check.message}`);
    }
  }
  // The old file opens first: a wrong passphrase stops here, before any new key is derived.
  const pair = decryptAdminKey(envelope, oldPassphrase);
  try {
    const next = encryptAdminKey(pair, newPassphrase, { iterations, ...(hint !== undefined ? { hint } : {}) });
    const check = decryptAdminKey(next, newPassphrase);
    if (check.publicKey !== envelope.publicKey) {
      throw new Error('admin key: the re-encrypted file does not hold the same key: nothing was written');
    }
    return next;
  } finally {
    pair.privateKeyPkcs8.fill(0);
  }
}
