import { readAdminIdentity, type AllowApi } from '../allowFlow.js';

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
