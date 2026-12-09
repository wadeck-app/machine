import { KEEP_PRESETS, MAX_CUSTOM_DURATIONS, MAX_CUSTOM_MINUTES, MIN_CUSTOM_MINUTES, DEFAULT_KEEP, keepChoices, type KeepSetting } from '@wadeck-app/machine-webcrypto';

// What the extension keeps on disk (`chrome.storage.local`). NEVER the passphrase and NEVER the key: the encrypted key file (already readable on disk by a
// same-user process, AR-7, and useless without the passphrase) and settings. Strict: a stored value that does not fit is a loud error, not a default.

export interface StoredState {
  v: 1;
  paired: boolean;
  /** The pinned admin key (32 hex), null until paired. */
  keyId: string | null;
  publicKey: string | null;
  /** The origins that completed pairing: an exact match decides who may ask for a signature. */
  origins: string[];
  /** `signOnlyWithExtension`: downgrade detection for the page (UX, not enforcement: review H7). Switched off only from this popup. */
  signOnlyWithExtension: boolean;
  /** The encrypted admin key file, imported in the popup at pairing (open question 3, taken as the recommendation of spec section 17). */
  keyFile: string | null;
  /** The chosen "Keep unlocked for": a preset or one of `customMinutes`. */
  keep: KeepSetting;
  /** The durations the user added, in minutes (ascending, no preset, no duplicate, at most MAX_CUSTOM_DURATIONS). */
  customMinutes: number[];
}

export const EMPTY_STATE: StoredState = {
  v: 1,
  paired: false,
  keyId: null,
  publicKey: null,
  origins: [],
  signOnlyWithExtension: false,
  keyFile: null,
  keep: DEFAULT_KEEP,
  customMinutes: [],
};

export class StoredStateError extends Error {
  constructor(field: string, problem: string) {
    super(`the extension's stored data is damaged (${field}: ${problem}). Nothing was signed. Fix: open the extension window and press "Erase the extension's data" (pairing and durations are cleared, pair it again), or remove the extension and load it again`);
    this.name = 'StoredStateError';
  }
}

const FIELDS = ['v', 'paired', 'keyId', 'publicKey', 'origins', 'signOnlyWithExtension', 'keyFile', 'keep', 'customMinutes'] as const;
const KEY_ID = /^[0-9a-f]{32}$/;
const WEB_ORIGIN = /^https?:\/\/[^/?#\s]+$/;

/** Validates the custom list on its own (the popup edits it too). Throws a StoredStateError naming the problem. */
export function assertCustomMinutes(value: unknown): asserts value is number[] {
  if (!Array.isArray(value)) throw new StoredStateError('customMinutes', 'not a list');
  if (value.length > MAX_CUSTOM_DURATIONS) throw new StoredStateError('customMinutes', `more than ${MAX_CUSTOM_DURATIONS} durations`);
  const presets = KEEP_PRESETS.map(p => p.value as string);
  const seen = new Set<number>();
  for (const m of value) {
    if (typeof m !== 'number' || !Number.isSafeInteger(m) || m < MIN_CUSTOM_MINUTES || m > MAX_CUSTOM_MINUTES) {
      throw new StoredStateError('customMinutes', `${JSON.stringify(m)} is not a whole number of minutes from ${MIN_CUSTOM_MINUTES} to ${MAX_CUSTOM_MINUTES}`);
    }
    if (presets.includes(String(m))) throw new StoredStateError('customMinutes', `${m} is already a preset`);
    if (seen.has(m)) throw new StoredStateError('customMinutes', `${m} appears twice`);
    seen.add(m);
  }
}

export function parseStoredState(raw: unknown): StoredState {
  if (raw === undefined) return structuredClone(EMPTY_STATE);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new StoredStateError('state', 'not an object');
  const s = raw as Record<string, unknown>;
  for (const key of Object.keys(s)) {
    if (!(FIELDS as readonly string[]).includes(key)) throw new StoredStateError(key, 'unknown field');
  }
  if (s.v !== 1) throw new StoredStateError('v', `unsupported version ${JSON.stringify(s.v)}, this build reads version 1`);
  if (typeof s.paired !== 'boolean') throw new StoredStateError('paired', 'not true or false');
  if (typeof s.signOnlyWithExtension !== 'boolean') throw new StoredStateError('signOnlyWithExtension', 'not true or false');
  if (s.keyId !== null && (typeof s.keyId !== 'string' || !KEY_ID.test(s.keyId))) throw new StoredStateError('keyId', 'not 32 lowercase hex characters');
  if (s.publicKey !== null && (typeof s.publicKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(s.publicKey))) throw new StoredStateError('publicKey', 'not a 43-character base64url key');
  if (s.keyFile !== null && typeof s.keyFile !== 'string') throw new StoredStateError('keyFile', 'not text');
  if (!Array.isArray(s.origins) || s.origins.some(o => typeof o !== 'string' || !WEB_ORIGIN.test(o))) throw new StoredStateError('origins', 'not a list of http(s) origins without a path');
  assertCustomMinutes(s.customMinutes);
  if (typeof s.keep !== 'string' || !keepChoices(s.customMinutes).some(o => o.value === s.keep)) throw new StoredStateError('keep', `${JSON.stringify(s.keep)} is not one of the choices`);
  if (s.paired && (s.keyId === null || s.publicKey === null)) throw new StoredStateError('keyId', 'paired without a pinned key');
  if (s.paired && s.keyFile === null) throw new StoredStateError('keyFile', 'paired without a key file');
  if (s.paired && s.origins.length === 0) throw new StoredStateError('origins', 'paired without an origin');
  if (!s.paired && (s.signOnlyWithExtension || s.keyId !== null || s.keyFile !== null || s.origins.length > 0)) throw new StoredStateError('paired', 'not paired but pairing data is present');
  return {
    v: 1,
    paired: s.paired,
    keyId: s.keyId,
    publicKey: s.publicKey,
    origins: [...(s.origins as string[])],
    signOnlyWithExtension: s.signOnlyWithExtension,
    keyFile: s.keyFile,
    keep: s.keep,
    customMinutes: [...s.customMinutes],
  };
}
