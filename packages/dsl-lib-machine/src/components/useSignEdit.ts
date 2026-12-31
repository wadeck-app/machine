import { useCallback } from 'react';
import type { AllowApi, AllowContext } from '../lib/allowFlow.js';
import { editNotDelivered, editOutcome, prepareEdit, RECORDED_BUT_NOT_DELIVERED, signAndSubmitEdit, type EditAction, type EditOutcome, type EditRef } from '../lib/allowedEdit.js';

// The signing run of a delete or a change of lifetime, shared by the dialog and by the lifetime select of the Allowed table.

export interface SignEditRequest {
  context: AllowContext;
  /** The machine as the page shows it: the version is the one the edit must still be built on. */
  machine: { name: string; version: number | null };
  refs: EditRef[];
  action: EditAction;
  /** null: the key is held in this page or by the extension. */
  passphrase: string | null;
  /** The person chose to sign on the copy held here without reading the machine. */
  onCopy?: boolean;
}

/** Signs and posts. Resolves with the line of the page (delivered, or recorded but not delivered); rejects when nothing was stored. */
export function useSignEdit(api: AllowApi): (request: SignEditRequest) => Promise<EditOutcome> {
  return useCallback(
    async ({ context, machine, refs, action, passphrase, onCopy = false }) => {
      const now = Math.floor(Date.now() / 1000);
      const version = machine.version ?? 0;
      // Prepared now, so that what is signed is what the person picked at the time of the signature.
      const toSign = await prepareEdit(context, version, refs, action, now);
      try {
        // Another machine: the edit is rebuilt on the policy READ from it (same entries, same action, same version as the page shows), never signed on the copy unless chosen.
        const result = await signAndSubmitEdit(api, context, toSign, passphrase, now, undefined, { onCopy, rebuild: (fresh) => prepareEdit(fresh, version, refs, action, now) });
        return editOutcome(toSign, machine.name, result);
      } catch (e) {
        const message = (e as Error).message;
        if (RECORDED_BUT_NOT_DELIVERED.test(message)) {
          return editNotDelivered(toSign, machine.name, message);
        }
        throw e;
      }
    },
    [api],
  );
}
