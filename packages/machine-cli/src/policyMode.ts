import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { keyId, type PolicyMode } from '@wadeck-app/machine-core';
import { SECRETS_DIRNAME } from './paths.js';

// Who manages the allow list of THIS machine (hard rule 4 as amended). No mode file means mode `admin` (delegation, the default).
// The mode file pins the PUBLIC key of the local policy key: it has the trust level of the admin pin file (admin.json), nothing more.
//
// Two policy lines never share a file or a counter, so that a mode change cannot lower a version (T-16):
//   admin line: policy.json (policy-deny.json when the list holds blocks) + policy-state.json          (signed by the admin key, domain machine/policy/v1)
//   local line: policy-local.json (policy-local-deny.json when it holds blocks) + policy-local-state.json (signed by the local policy key, domain machine/policy-local/v1)

export const policyModeFile = (configDir: string): string => join(configDir, 'policy-mode.json');
export const localPolicyKeyFile = (configDir: string): string => join(configDir, SECRETS_DIRNAME, 'policy.key.json');

export interface PolicyFiles {
  /** The signed policy of a list WITHOUT blocks: the name every build reads. */
  policy: string;
  /**
   * The signed policy of a list WITH blocks (deny-list.md, Q1): another name, so that a build that predates the deny list (after `machine cli rollback`) finds no policy and
   * refuses everything instead of enforcing the allow list and ignoring the blocks. At most one of the two files is current; when both are there the higher version wins.
   */
  denyPolicy: string;
  state: string;
}

/** The file NAMES of a line (the generation store uses them on an injected file system). */
export const policyFileNames = (mode: PolicyMode): PolicyFiles =>
  mode === 'local'
    ? { policy: 'policy-local.json', denyPolicy: 'policy-local-deny.json', state: 'policy-local-state.json' }
    : { policy: 'policy.json', denyPolicy: 'policy-deny.json', state: 'policy-state.json' };

export const policyFiles = (configDir: string, mode: PolicyMode): PolicyFiles => {
  const names = policyFileNames(mode);
  return { policy: join(configDir, names.policy), denyPolicy: join(configDir, names.denyPolicy), state: join(configDir, names.state) };
};

// The generation store of the admin line (policy-deltas-candidate.md 2.5): exact names only, so archives, temps and probes never match.
export const STORE_GENERATION_PATTERN = /^policy-store\.\d{10}\.json$/;
export const STORE_RESET_NAME = 'policy-store.reset.json';

/** The generation files of the admin line, oldest first (names only). The local line has no store. */
export function storeGenerationNames(configDir: string): string[] {
  try {
    return readdirSync(configDir).filter((n) => STORE_GENERATION_PATTERN.test(n)).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw e;
  }
}

/**
 * The policy files of a line that exist now: what a mode change moves aside, never deletes (decision 68). The admin line includes every generation file and the
 * reset file; the mirror (`policy-state.json`) is NOT here: it survives a mode switch so that the rollback floor does too.
 */
export const existingPolicyFiles = (configDir: string, mode: PolicyMode): string[] => {
  const files = policyFiles(configDir, mode);
  const store = mode === 'admin' ? [...storeGenerationNames(configDir), STORE_RESET_NAME].map((n) => join(configDir, n)) : [];
  return [files.policy, files.denyPolicy, ...store].filter((file) => existsSync(file));
};

export type ModeInfo = { mode: 'admin' } | { mode: 'local'; localPublicKey: string; localKeyId: string; since: number };

const FIX = `restore it from a backup, or, with the daemon stopped, delete it to go back to mode admin (see "Forgotten local passphrase" in getting-started.md)`;

/** The policy mode of this machine. A mode file that is damaged is an error naming the file, never silently mode `admin`. */
export function readPolicyMode(configDir: string): ModeInfo {
  const file = policyModeFile(configDir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { mode: 'admin' };
    }
    throw new Error(`cannot read ${file}: ${(e as Error).message}`);
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`${file} is corrupt or invalid (not valid JSON): ${FIX}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${file} is corrupt or invalid (not an object): ${FIX}`);
  }
  const keys = Object.keys(raw);
  const unknown = keys.find((k) => !['v', 'mode', 'localPublicKey', 'localKeyId', 'since'].includes(k));
  if (unknown !== undefined) {
    throw new Error(`${file} is corrupt or invalid (unknown field "${unknown}"): ${FIX}`);
  }
  if (raw.v !== 1 || raw.mode !== 'local' || typeof raw.localPublicKey !== 'string' || typeof raw.localKeyId !== 'string' || typeof raw.since !== 'number') {
    throw new Error(`${file} is corrupt or invalid (unexpected content): ${FIX}`);
  }
  let matches = false;
  try {
    matches = keyId(raw.localPublicKey) === raw.localKeyId;
  } catch {
    matches = false;
  }
  if (!matches) {
    throw new Error(`${file} is corrupt or invalid (the key id does not match the public key): ${FIX}`);
  }
  return { mode: 'local', localPublicKey: raw.localPublicKey, localKeyId: raw.localKeyId, since: raw.since };
}

export function modeFileContent(info: Extract<ModeInfo, { mode: 'local' }>): string {
  return `${JSON.stringify({ v: 1, mode: 'local', localPublicKey: info.localPublicKey, localKeyId: info.localKeyId, since: info.since }, null, 2)}\n`;
}

/** A cheap fingerprint of every file that decides what is allowed: the daemon reloads its network when it changes (a `policy allow` applies at once). */
export function policyFingerprint(configDir: string): string {
  const admin = policyFiles(configDir, 'admin');
  const local = policyFiles(configDir, 'local');
  // The store (2.5): the NAME of the highest generation (a commit creates a new name, so a commit always changes this) and the mirror, with size and time.
  const top = storeGenerationNames(configDir).pop();
  const files = [policyModeFile(configDir), admin.policy, admin.denyPolicy, local.policy, local.denyPolicy, admin.state, ...(top === undefined ? [] : [join(configDir, top)])];
  return [top ?? 'no-store', ...files.map((file) => stat(file))].join('|');
}

function stat(file: string): string {
  try {
    const s = statSync(file);
    return `${s.mtimeMs}:${s.size}:${s.ino}`;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return 'absent';
    }
    throw e;
  }
}
