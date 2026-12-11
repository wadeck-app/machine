import { useState } from 'react';
import { readAdminKeyHint, type AllowApi } from '../lib/allowFlow.js';
import { elevateForRemote } from '../lib/remoteRequestsFlow.js';
import type { RemoteRequests } from './useRemoteRequests.js';

/** The Unlock of the admin key to read the other machines: the PIN, the hint of the key, then the form that signs the lists (ConfirmSignModal). */
export function useRemoteUnlock(api: AllowApi, remoteState: RemoteRequests) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  const start = async () => {
    setStartError(null);
    try {
      // The PIN first, before the passphrase form (same order as the Allow button).
      await elevateForRemote(api);
      // The hint of the key is stored in clear: on screen before the passphrase is typed (a damaged key file stops here, with its fix).
      setHint((await readAdminKeyHint(api)) ?? null);
      setModalError(null);
      setAsking(true);
    } catch (e) {
      setStartError((e as Error).message);
    }
  };

  const confirm = (take: () => string | null) => {
    setBusy(true);
    setModalError(null);
    remoteState.unlockAndPull(take).then(
      () => {
        setBusy(false);
        setAsking(false);
      },
      (e: unknown) => {
        setModalError((e as Error).message);
        setBusy(false);
      },
    );
  };

  return { asking, busy, modalError, startError, hint, start, confirm, cancel: () => setAsking(false) };
}

export type RemoteUnlock = ReturnType<typeof useRemoteUnlock>;
