import { useEffect, useRef, useState } from 'react';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import { reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { failedAllow, loadContext, prepareAllow, readAdminKeyHint, type AllowApi, type AllowContext, type AllowPrepared } from '../lib/allowFlow.js';
import { dismissFailureMessage } from '../lib/dismissNotice.js';
import { signerRoute } from '../lib/signer/signerRoute.js';

export type AllowPhase =
  | { kind: 'loading' }
  | { kind: 'ready'; context: AllowContext; prepared: AllowPrepared; hint: string | undefined }
  | { kind: 'info'; message: string }
  | { kind: 'failed'; message: string; auditNote?: AuditNote }
  | { kind: 'signing'; context: AllowContext; prepared: AllowPrepared; hint: string | undefined };

export interface AllowPhaseInput {
  api: AllowApi;
  machine: { uuid: string; name: string };
  /** The row as it is signed. */
  row: { shell: string; command: string; peer?: string; renewal?: unknown; inputDecl?: InputDeclaration };
  /** The entry is the generic template of the command (signed as typed). */
  generic: boolean;
  renewal: Parameters<typeof prepareAllow>[1]['renewal'];
  onAlreadyAllowed: (() => Promise<void>) | undefined;
}

/** The phase of the Allow dialog, starting with the read of the policy of the machine and the preparation of the change, before any passphrase is asked. */
export function useAllowPhase({ api, machine, row, generic, renewal, onAlreadyAllowed }: AllowPhaseInput) {
  const [phase, setPhase] = useState<AllowPhase>({ kind: 'loading' });
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const context = await loadContext(api, machine.uuid);
        const prepared = await prepareAllow(context, { shell: row.shell, command: row.command, ...(generic ? { typed: true } : {}), ...(renewal !== undefined ? { renewal } : {}), ...(row.inputDecl !== undefined ? { input: row.inputDecl } : {}) }, Math.floor(Date.now() / 1000));
        if (!mounted.current) {
          return;
        }
        // A permanent entry already there: nothing to sign. An entry with limits is not "already allowed": the choice below renews it (checked again when signing).
        if (!prepared.changed) {
          const base = `${row.shell} ${JSON.stringify(row.command)} is already allowed on "${machine.name}": nothing to sign.`;
          if (onAlreadyAllowed === undefined) {
            setPhase({ kind: 'info', message: `${base} The list below catches up at its next refresh.` });
            return;
          }
          // The owner removes what is obsolete now (a request notice never ends by itself): the row goes at once, and a failure is said with the way out.
          try {
            await onAlreadyAllowed();
            if (mounted.current) {
              setPhase({ kind: 'info', message: `${base} Its request notice was removed from the list.` });
            }
          } catch (e) {
            if (mounted.current) {
              setPhase({ kind: 'failed', message: `${base} Its request notice could not be removed: ${dismissFailureMessage(e)}. Use Dismiss on its row.` });
            }
          }
          return;
        }
        // The hint of the key is stored in clear: read it now, so it is on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        // With the extension signing, the page never reads the key file: its hint is shown in the extension window.
        const hint = signerRoute.enabled() ? undefined : await readAdminKeyHint(api);
        if (!mounted.current) {
          return;
        }
        setPhase({ kind: 'ready', context, prepared, hint });
      } catch (e) {
        // The refusal happens here, before any daemon route (the command text, the base, the context): it leaves ONE audit line (decision 125), and the dialog says so.
        const note = await reportAdminFailure(api, failedAllow({ target: machine }, row), e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'failed', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [api, machine.uuid, machine.name, row.shell, row.command, generic, row.renewal, row.peer]);

  return { phase, setPhase, mounted };
}
