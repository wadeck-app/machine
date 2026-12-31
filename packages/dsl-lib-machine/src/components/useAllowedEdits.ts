import { useRef, useState } from 'react';
import { loadContext, type AllowApi } from '../lib/allowFlow.js';
import { auditNoteOf, NOT_ATTEMPTED, reportAdminFailure } from '../lib/adminFailure.js';
import { failedEdit, type EditAction, type EditOutcome } from '../lib/allowedEdit.js';
import { lifetimeInput, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { ReadUnavailableError } from '../lib/policyReadFlow.js';
import { SignerError } from '../lib/signer/bodySigner.js';
import { extensionReadyIn } from '../lib/signer/extensionReady.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { refOf, type EditFailure } from './AllowedEditDialog.js';
import type { AllowedEntryData, AllowedMachineData } from './AllowedList.js';
import { usePendingExtensionAsk } from './usePendingExtensionAsk.js';
import { useSignEdit } from './useSignEdit.js';

// The changes of the Allowed page: the dialog that is open, the signature started from the table and the line of the last change.

/** The edit whose dialog is open. */
export interface Editing {
  machine: string;
  action: EditAction['kind'];
  rows: AllowedEntryData[];
  choice?: LifetimeChoice;
  failure?: EditFailure;
}

const STILL_WAITING = 'Still waiting for the extension on the previous change: nothing more was changed. Click Sign or Refuse in its window, or press Cancel, then pick again.';

export function useAllowedEdits(api: AllowApi, onRefresh: ((source?: string) => Promise<void>) | undefined) {
  // What the last change did (signed, delivered or not), kept until the next one.
  const [outcome, setOutcome] = useState<EditOutcome | null>(null);
  // The dialog and the signature started from the table live here: a change of tab unmounts the block of a machine, not them.
  const [editing, setEditing] = useState<Editing | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const canCancel = usePendingExtensionAsk();
  const signEdit = useSignEdit(api);

  const onEdited = (done: EditOutcome): void => {
    setOutcome(done);
    // The list is the daemon's own again (a signed change is recorded here even when its delivery failed).
    void onRefresh?.('allowed');
  };

  // Picking a lifetime starts the extension signature; whatever that path cannot do opens the dialog.
  const signDirect = async (machine: AllowedMachineData, rows: AllowedEntryData[], choice: LifetimeChoice): Promise<void> => {
    const open = (failed?: EditFailure): void => setEditing({ machine: machine.uuid, action: 'lifetime', rows, choice, ...(failed !== undefined ? { failure: failed } : {}) });
    const refs = rows.map(refOf);
    try {
      if (signerRoute.enabled() && signerRoute.snapshot().detection === null) {
        await signerRoute.check();
      }
      const route = signerRoute.snapshot();
      const resolution = lifetimeInput(choice);
      // Only an extension that shows what changes replaces the dialog.
      if (!extensionReadyIn(route) || route.detection?.state !== 'present' || route.detection.status?.previousPolicy !== true || !resolution.ok) {
        open();
        return;
      }
      const context = await loadContext(api, machine.uuid);
      onEdited(await signEdit({ context, machine, refs, action: { kind: 'lifetime', lifetime: resolution.flags }, passphrase: null }));
    } catch (e) {
      const message = (e as Error).message;
      // A choice of the person (Cancel, Refuse, no PIN) is a neutral line, not a failure.
      if ((e instanceof SignerError && e.code === 'cancelled') || NOT_ATTEMPTED.test(message)) {
        setOutcome({ tone: 'default', text: message });
        return;
      }
      // The signing flow has reported its own failures; what failed before it is reported here (one audit line, decision 125).
      const auditNote = auditNoteOf(e) ?? (await reportAdminFailure(api, failedEdit({ target: machine }, 'lifetime', refs), e, 'derive'));
      open({ message, auditNote: auditNote ?? null, unavailable: e instanceof ReadUnavailableError ? e : null });
    }
  };

  const begin = (machine: AllowedMachineData, action: EditAction['kind'], rows: AllowedEntryData[], choice?: LifetimeChoice): void => {
    if (pendingRef.current) {
      setOutcome({ tone: 'warning', text: STILL_WAITING });
      return;
    }
    // Custom without its value yet: the dialog asks it.
    if (action !== 'lifetime' || choice === undefined || (choice.kind === 'custom' && choice.customText === '')) {
      setEditing({ machine: machine.uuid, action, rows, ...(choice !== undefined ? { choice } : {}) });
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setOutcome(null);
    void signDirect(machine, rows, choice).finally(() => {
      pendingRef.current = false;
      setPending(false);
    });
  };

  return { outcome, onEdited, editing, setEditing, pending, canCancel, begin };
}
