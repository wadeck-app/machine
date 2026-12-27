import React from 'react';
import { readAdminIdentity, type AllowApi } from '../lib/allowFlow.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import type { RemoteUnlock } from './useRemoteUnlock.js';

/** The form that signs the read-only `requests-list` of every other machine with the admin key (passphrase, or one click per machine in the extension). */
export function RemoteUnlockModal({ unlock, peers, self, api }: { unlock: RemoteUnlock; peers: Array<{ name: string }>; self: { uuid: string } | undefined; api: AllowApi }) {
  if (!unlock.asking) {
    return null;
  }
  return (
    <ConfirmSignModal
      title="Unlock the admin key to see the other machines"
      details={[]}
      warning=""
      summary={`Reads what is waiting on ${peers.map((p) => p.name).join(', ')}: nothing is run or changed.`}
      confirmLabel="Sign and show"
      busy={unlock.busy}
      error={unlock.modalError}
      hint={unlock.hint}
      // With the extension: one `requests-list` per machine, one click in its window for each (no timer, no batch). The pairing reads the admin key of this machine when pressed.
      extensionSigning
      // Nothing to choose or type: the first extension window opens by itself.
      autoStartExtension
      extensionIdentity={self === undefined ? undefined : () => readAdminIdentity(api)}
      onConfirm={unlock.confirm}
      onCancel={unlock.cancel}
    />
  );
}
