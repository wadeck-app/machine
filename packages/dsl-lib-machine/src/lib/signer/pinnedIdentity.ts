import { readAdminIdentity, readKeyFile, type AllowApi } from '../allowFlow.js';

// The admin key this machine pinned (id and public key: public data, the key file is never read), for a page that has no policy context of its own: this machine is
// found in the list of machines, its policy context carries the pinned key.

export async function readSelfAdminIdentity(api: AllowApi): Promise<{ adminKeyId: string; adminPublicKey: string }> {
  await api.elevate();
  const answer = (await api.get('/machines')) as { machines?: Array<{ uuid?: unknown; self?: unknown }> } | null;
  const self = answer?.machines?.find((m) => m.self === true);
  if (typeof self?.uuid !== 'string') {
    throw new Error('This machine is not in the machine list: initialize it (machine init) and reload the page. Nothing was paired.');
  }
  return readAdminIdentity(api, self.uuid);
}

/**
 * What a pair message carries: the pinned identity and the ENCRYPTED key file (GET /admin-key, a sensitive route: the PIN may be asked first). The same file the page
 * already reads to unlock in the browser; the extension computes the key id from it and refuses a mismatch. A failure is the caller's to show (nothing was paired).
 */
export async function readSelfPairProposal(api: AllowApi): Promise<{ adminKeyId: string; adminPublicKey: string; keyFile: string }> {
  return withKeyFile(api, await readSelfAdminIdentity(api));
}

/** An identity plus the encrypted key file of this machine (the PIN is asked first when it is not valid any more). */
export async function withKeyFile<T extends { adminKeyId: string; adminPublicKey: string }>(api: AllowApi, who: T): Promise<T & { keyFile: string }> {
  await api.elevate();
  return { ...who, keyFile: await readKeyFile(api) };
}
