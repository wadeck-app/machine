import { useEffect, useRef, useState } from 'react';
import { loadContext, readAdminKeyHint, type AllowApi, type AllowContext } from '../lib/allowFlow.js';
import { reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { failedEdit, prepareEdit, type EditAction, type EditPrepared, type EditRef } from '../lib/allowedEdit.js';
import type { lifetimeInput } from '../lib/lifetimeChoice.js';
import type { AllowedMachineData } from './AllowedList.js';

export type AllowedEditPhase = { kind: 'loading' } | { kind: 'ready'; context: AllowContext; hint: string | undefined } | { kind: 'failed'; message: string; auditNote?: AuditNote };

/** The next policy for the change, or why the policy refuses it. */
export type AllowedEditPreview = { prepared: EditPrepared } | { problem: string };

export interface AllowedEditPreviewInput {
  api: AllowApi;
  machine: AllowedMachineData;
  action: EditAction['kind'];
  /** The exact entries of the click. */
  refs: EditRef[];
  /** The lifetime chosen (a change of lifetime only). */
  resolution: ReturnType<typeof lifetimeInput>;
}

/**
 * The phase of the dialog (the policy of the machine read, before any passphrase) and the next policy it would sign: a deletion is prepared at once, a change of lifetime again for each
 * lifetime chosen (no secret involved). `mounted` tells async callers that the dialog is still there.
 */
export function useAllowedEditPreview({ api, machine, action, refs, resolution }: AllowedEditPreviewInput) {
  const [phase, setPhase] = useState<AllowedEditPhase>({ kind: 'loading' });
  const [preview, setPreview] = useState<AllowedEditPreview | null>(null);
  const mounted = useRef(true);
  const latest = useRef(0);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const context = await loadContext(api, machine.uuid);
        // Everything the policy can refuse is refused now, before the passphrase (a policy that moved, a base the pinned key did not sign).
        if (action === 'delete') {
          const prepared = await prepareEdit(context, machine.version ?? 0, refs, { kind: 'delete' }, Math.floor(Date.now() / 1000));
          if (mounted.current) {
            setPreview({ prepared });
          }
        }
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'ready', context, hint });
        }
      } catch (e) {
        // The refusal happens here, before any daemon route (a policy that moved, a base the pinned key did not sign): ONE audit line (decision 125), and the dialog says so.
        const note = await reportAdminFailure(api, failedEdit({ target: machine }, action, refs), e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'failed', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
    // One load per dialog: the selection and the machine are those of the click.
  }, [api, machine.uuid, machine.version, action, refs]);

  // A new lifetime: the next policy again for each choice (no secret involved).
  const context = phase.kind === 'ready' ? phase.context : undefined;
  useEffect(() => {
    if (action !== 'lifetime' || context === undefined || !resolution.ok) {
      return;
    }
    const mine = ++latest.current;
    prepareEdit(context, machine.version ?? 0, refs, { kind: 'lifetime', lifetime: resolution.flags }, Math.floor(Date.now() / 1000)).then(
      (prepared) => {
        if (mine === latest.current && mounted.current) {
          setPreview({ prepared });
        }
      },
      (e: unknown) => {
        if (mine === latest.current && mounted.current) {
          setPreview({ problem: (e as Error).message });
        }
      },
    );
  }, [action, context, resolution, machine.version, refs]);

  return { phase, preview, mounted };
}
