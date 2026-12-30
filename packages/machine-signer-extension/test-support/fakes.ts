import { keyId as coreKeyId } from '@wadeck-app/machine-core';
import type { UnlockedAdminKey } from '@wadeck-app/machine-webcrypto';
import type { HolderClock } from '@wadeck-app/machine-webcrypto';
import { markLocked, isKeyLocked } from '@wadeck-app/machine-webcrypto/src/signed.js';
import { newPair, webKeyFrom } from '@wadeck-app/machine-webcrypto/test-support/kit.js';
import type { StoredState } from '../src/storedState.js';

// Test doubles for the signer core: a clock that moves only when told, a storage in memory, and a "key file" whose unlock is instant (the real PBKDF2 of
// unlockAdminKey is exercised once, in realUnlock.test.ts: the machine is a working desktop).

export const PASSPHRASE = 'correct horse battery staple 7391';
export const WRONG_PASSPHRASE = 'not the passphrase at all, sorry 1';

export interface ManualClock extends HolderClock {
  advance(ms: number): void;
}

export function manualClock(start = 1_800_000_000_000): ManualClock {
  let t = start;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimeout(fn, ms) {
      const id = next++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) {
          break;
        }
        timers.delete(due[0]);
        t = due[1].at;
        due[1].fn();
      }
      t = end;
    },
  };
}

export interface MemoryStorage {
  raw: unknown;
  saves: StoredState[];
  load(): Promise<unknown>;
  save(state: StoredState): Promise<void>;
}

export function memoryStorage(initial?: StoredState): MemoryStorage {
  const storage: MemoryStorage = {
    raw: initial === undefined ? undefined : structuredClone(initial),
    saves: [],
    async load() {
      return storage.raw === undefined ? undefined : structuredClone(storage.raw);
    },
    async save(state) {
      storage.raw = structuredClone(state);
      storage.saves.push(structuredClone(state));
    },
  };
  return storage;
}

/** A key pair, its fake key file and the unlock that goes with them. */
export async function fakeKeyKit(options: { passphrase?: string } = {}) {
  const accepted = options.passphrase ?? PASSPHRASE;
  const pair = newPair();
  // The shape of a real envelope (version, kdf, cipher, public key): the pairing checks it without the passphrase. The ciphertext is not real.
  const keyFile = JSON.stringify({ v: 1, publicKey: pair.publicKey, kdf: { name: 'pbkdf2-sha256', iterations: 600000, salt: 'A'.repeat(22) }, cipher: { name: 'aes-256-gcm', iv: 'A'.repeat(16) }, ciphertext: 'A'.repeat(32) });
  const keyId = coreKeyId(pair.publicKey);
  const unlocks: Array<{ file: string }> = [];
  const keys: UnlockedAdminKey[] = [];
  const unlockKey = async (file: string, passphrase: string): Promise<UnlockedAdminKey> => {
    unlocks.push({ file });
    if (passphrase !== accepted) {
      throw new Error('admin key file: wrong passphrase or damaged key file');
    }
    const parsed = JSON.parse(file) as { publicKey?: string };
    if (parsed.publicKey !== pair.publicKey) {
      throw new Error('admin key file: wrong passphrase or damaged key file');
    }
    // A fresh CryptoKey per unlock, as unlockAdminKey does: locking one never locks another.
    const own = await webKeyFrom(pair);
    const key: UnlockedAdminKey = {
      privateKey: own,
      publicKeyRaw: new Uint8Array(0),
      publicKey: pair.publicKey,
      keyId,
      lock: () => markLocked(own),
      isLocked: () => isKeyLocked(own),
    };
    keys.push(key);
    return key;
  };
  return { pair, keyFile, keyId, publicKey: pair.publicKey, unlockKey, unlocks, keys };
}
