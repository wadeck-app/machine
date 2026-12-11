import { useEffect, useRef, useState } from 'react';
import { loadAliasesContext } from '../lib/aliasesFlow.js';
import { readAdminKeyHint, type AllowApi } from '../lib/allowFlow.js';
import { reportAdminFailure } from '../lib/adminFailure.js';
import type { AliasesPhase } from '../lib/aliasesPhase.js';

/** The phase of the Aliases dialog, starting with the read of the aliases context and of the key hint; `mounted` tells async callers that the dialog is still there. */
export function useAliasesPhase(api: AllowApi, row: { uuid: string; name: string }) {
  const [phase, setPhase] = useState<AliasesPhase>({ kind: 'loading' });
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const context = await loadAliasesContext(api);
        // The hint of the key is stored in clear: read it now, so it is on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'form', context, hint });
        }
      } catch (e) {
        // Refused before any signature (the machine, the context, the key file): ONE audit line (decision 125), and the dialog says so.
        const note = await reportAdminFailure(api, { action: 'alias', target: { uuid: row.uuid, name: row.name } }, e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'refused', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [api]);

  return { phase, setPhase, mounted };
}
