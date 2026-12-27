import type { PolicyBody } from '@wadeck-app/machine-core';
import { KEEP_PRESETS, assertBodyForDomain, MAX_CUSTOM_DURATIONS, MAX_CUSTOM_MINUTES, MIN_CUSTOM_MINUTES, EXTENSION_DEFAULT_KEEP, keepChoices, type KeepSetting } from '@wadeck-app/machine-webcrypto';

// What the extension keeps on disk (`chrome.storage.local`). NEVER the passphrase and NEVER the key: the encrypted key file (already readable on disk by a
// same-user process, AR-7, and useless without the passphrase) and settings. Strict: a stored value that does not fit is a loud error, not a default.

/** The last policy this extension signed itself for one machine, after the signature verified (spec section 18). Never taken from a page. */
export interface PolicyBaseline {
  body: PolicyBody;
  /** Epoch seconds, from the extension's clock: the oldest is forgotten first when there are too many machines. */
  signedAt: number;
}

/** At most this many machines keep a baseline (about 20 KiB each for a long policy; storage.local holds 10 MiB). */
export const MAX_BASELINES = 20;

export interface StoredState {
  /** Schema version. 2 adds `baselines`; version 1 is still read (no baseline) and rewritten as 2 at the next save. */
  v: 2;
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
  /** Per target machine (uuid): the baseline of the summary of the next policy. Erased by unpair and erase. */
  baselines: Record<string, PolicyBaseline>;
}

export const EMPTY_STATE: StoredState = {
  v: 2,
  paired: false,
  keyId: null,
  publicKey: null,
  origins: [],
  signOnlyWithExtension: false,
  keyFile: null,
  keep: EXTENSION_DEFAULT_KEEP,
  customMinutes: [],
  baselines: {},
};

export class StoredStateError extends Error {
  constructor(field: string, problem: string) {
    super(`the extension's stored data is damaged (${field}: ${problem}). Nothing was signed. Fix: open the extension window and press "Erase the extension's data" (pairing and durations are cleared, pair it again), or remove the extension and load it again`);
    this.name = 'StoredStateError';
  }
}

const FIELDS = ['v', 'paired', 'keyId', 'publicKey', 'origins', 'signOnlyWithExtension', 'keyFile', 'keep', 'customMinutes', 'baselines'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function parseBaselines(value: unknown, keyId: string | null): Record<string, PolicyBaseline> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StoredStateError('baselines', 'not an object keyed by machine');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_BASELINES) {
    throw new StoredStateError('baselines', `more than ${MAX_BASELINES} machines`);
  }
  if (entries.length > 0 && keyId === null) {
    throw new StoredStateError('baselines', 'baselines are present but no admin key is pinned');
  }
  const out: Record<string, PolicyBaseline> = {};
  for (const [target, raw] of entries) {
    if (!UUID.test(target)) {
      throw new StoredStateError('baselines', `${JSON.stringify(target)} is not a machine uuid`);
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new StoredStateError('baselines', `the entry of ${target} is not an object`);
    }
    const r = raw as Record<string, unknown>;
    for (const k of Object.keys(r)) if (k !== 'body' && k !== 'signedAt') {
      throw new StoredStateError('baselines', `the entry of ${target} has an unknown field ${JSON.stringify(k)}`);
    }
    if (typeof r.signedAt !== 'number' || !Number.isSafeInteger(r.signedAt) || r.signedAt < 0) {
      throw new StoredStateError('baselines', `the entry of ${target} has no valid signedAt`);
    }
    try {
      assertBodyForDomain('machine/policy/v1', r.body);
    } catch (e) {
      throw new StoredStateError('baselines', `the policy kept for ${target} is not valid (${(e as Error).message})`);
    }
    const body = r.body as PolicyBody;
    if (body.target !== target) {
      throw new StoredStateError('baselines', `the policy kept under ${target} is for machine ${body.target}`);
    }
    if (body.adminKeyId !== keyId) {
      throw new StoredStateError('baselines', `the policy kept for ${target} was signed by another admin key than the pinned one`);
    }
    out[target] = { body: structuredClone(body), signedAt: r.signedAt };
  }
  return out;
}
const KEY_ID = /^[0-9a-f]{32}$/;
const WEB_ORIGIN = /^https?:\/\/[^/?#\s]+$/;

/** Validates the custom list on its own (the popup edits it too). Throws a StoredStateError naming the problem. */
export function assertCustomMinutes(value: unknown): asserts value is number[] {
  if (!Array.isArray(value)) {
    throw new StoredStateError('customMinutes', 'not a list');
  }
  if (value.length > MAX_CUSTOM_DURATIONS) {
    throw new StoredStateError('customMinutes', `more than ${MAX_CUSTOM_DURATIONS} durations`);
  }
  const presets = KEEP_PRESETS.map(p => p.value as string);
  const seen = new Set<number>();
  for (const m of value) {
    if (typeof m !== 'number' || !Number.isSafeInteger(m) || m < MIN_CUSTOM_MINUTES || m > MAX_CUSTOM_MINUTES) {
      throw new StoredStateError('customMinutes', `${JSON.stringify(m)} is not a whole number of minutes from ${MIN_CUSTOM_MINUTES} to ${MAX_CUSTOM_MINUTES}`);
    }
    if (presets.includes(String(m))) {
      throw new StoredStateError('customMinutes', `${m} is already a preset`);
    }
    if (seen.has(m)) {
      throw new StoredStateError('customMinutes', `${m} appears twice`);
    }
    seen.add(m);
  }
}

export function parseStoredState(raw: unknown): StoredState {
  if (raw === undefined) {
    return structuredClone(EMPTY_STATE);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new StoredStateError('state', 'not an object');
  }
  const s = raw as Record<string, unknown>;
  for (const key of Object.keys(s)) {
    if (!(FIELDS as readonly string[]).includes(key)) {
      throw new StoredStateError(key, 'unknown field');
    }
  }
  if (s.v !== 1 && s.v !== 2) {
    throw new StoredStateError('v', `unsupported version ${JSON.stringify(s.v)}, this build reads versions 1 and 2`);
  }
  if (s.v === 1 && 'baselines' in s) {
    throw new StoredStateError('baselines', 'the field does not exist in version 1');
  }
  if (s.v === 2 && !('baselines' in s)) {
    throw new StoredStateError('baselines', 'missing in version 2');
  }
  if (typeof s.paired !== 'boolean') {
    throw new StoredStateError('paired', 'not true or false');
  }
  if (typeof s.signOnlyWithExtension !== 'boolean') {
    throw new StoredStateError('signOnlyWithExtension', 'not true or false');
  }
  if (s.keyId !== null && (typeof s.keyId !== 'string' || !KEY_ID.test(s.keyId))) {
    throw new StoredStateError('keyId', 'not 32 lowercase hex characters');
  }
  if (s.publicKey !== null && (typeof s.publicKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(s.publicKey))) {
    throw new StoredStateError('publicKey', 'not a 43-character base64url key');
  }
  if (s.keyFile !== null && typeof s.keyFile !== 'string') {
    throw new StoredStateError('keyFile', 'not text');
  }
  if (!Array.isArray(s.origins) || s.origins.some(o => typeof o !== 'string' || !WEB_ORIGIN.test(o))) {
    throw new StoredStateError('origins', 'not a list of http(s) origins without a path');
  }
  assertCustomMinutes(s.customMinutes);
  if (typeof s.keep !== 'string' || !keepChoices(s.customMinutes).some(o => o.value === s.keep)) {
    throw new StoredStateError('keep', `${JSON.stringify(s.keep)} is not one of the choices`);
  }
  if (s.paired && (s.keyId === null || s.publicKey === null)) {
    throw new StoredStateError('keyId', 'paired without a pinned key');
  }
  if (s.paired && s.keyFile === null) {
    throw new StoredStateError('keyFile', 'paired without a key file');
  }
  if (s.paired && s.origins.length === 0) {
    throw new StoredStateError('origins', 'paired without an origin');
  }
  if (!s.paired && (s.signOnlyWithExtension || s.keyId !== null || s.keyFile !== null || s.origins.length > 0)) {
    throw new StoredStateError('paired', 'not paired but pairing data is present');
  }
  const baselines = s.v === 1 ? {} : parseBaselines(s.baselines, s.keyId as string | null);
  if (!s.paired && Object.keys(baselines).length > 0) {
    throw new StoredStateError('baselines', 'not paired but baselines are present');
  }
  return {
    v: 2,
    paired: s.paired,
    keyId: s.keyId,
    publicKey: s.publicKey,
    origins: [...(s.origins as string[])],
    signOnlyWithExtension: s.signOnlyWithExtension,
    keyFile: s.keyFile,
    keep: s.keep,
    customMinutes: [...s.customMinutes],
    baselines,
  };
}
