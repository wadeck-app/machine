import { useEffect, useRef, useState } from 'react';
import { reportAdminFailure } from '../lib/adminFailure.js';
import { failedBatch, loadContexts, prepareBatch, readAdminKeyHint, type AllowApi, type AllowContext } from '../lib/allowFlow.js';
import type { BatchPhase } from '../lib/batchAllowModel.js';

export interface BatchLoadInput {
  api: AllowApi;
  /** Every machine of the batch, read once, whatever is ticked now: ticking an entry of a set later needs the policy of its machine. */
  machines: Array<{ uuid: string; name: string }>;
  /** The number of policies to sign (machines with something ticked); 0 skips the preparation. */
  groupCount: number;
  entriesOf: (contexts: ReadonlyMap<string, AllowContext>) => Parameters<typeof prepareBatch>[0];
}

/** The phase of the batch dialog, starting with the read of the policy of each machine and the refusal, before the passphrase, of what a policy cannot hold. */
export function useBatchAllowPhase({ api, machines, groupCount, entriesOf }: BatchLoadInput) {
  const [phase, setPhase] = useState<BatchPhase>({ kind: 'loading' });
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      let contexts: ReadonlyMap<string, AllowContext> | undefined;
      try {
        const read = await loadContexts(api, machines.map((m) => m.uuid));
        contexts = new Map(machines.map((m, i) => [m.uuid, read[i] as AllowContext]));
        // Everything the policies can refuse is refused now, before the passphrase: nothing is signed for any machine when one refuses.
        if (groupCount > 0) {
          const prepared = await prepareBatch(entriesOf(contexts), {}, Math.floor(Date.now() / 1000));
          if (!mounted.current) {
            return;
          }
          // Only this machine's own policy (installed here) can end the batch before the key is used; for the others "already allowed" on the copy held here is NOT trusted: the read decides.
          if (prepared.every((p) => !p.changed) && [...contexts.values()].every((c) => c.toSelf)) {
            setPhase({ kind: 'info', message: `The selected commands are already allowed on ${prepared.map((p) => `"${p.machine.name}"`).join(', ')}: nothing to sign.` });
            return;
          }
        }
        // The hint of the key is stored in clear: on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'ready', contexts, hint });
        }
      } catch (e) {
        // A command the policy cannot hold, a base the pinned key did not sign: refused here, before any daemon route. ONE audit line (decision 125), and the dialog says so.
        const note = await reportAdminFailure(api, contexts !== undefined && groupCount > 0 ? failedBatch(entriesOf(contexts)) : { action: 'allow' as const }, e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'failed', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
    // The selection is fixed for the life of the dialog (the parent keys it by the selection); the ticks of the sets are read when the owner confirms.
  }, []);

  return { phase, setPhase, mounted };
}
