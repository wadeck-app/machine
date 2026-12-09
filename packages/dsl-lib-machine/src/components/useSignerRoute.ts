import { useSyncExternalStore } from 'react';
import { signerRoute, type RouteSnapshot } from '../lib/signer/signerRoute.js';

/** Which route signs (`signOnlyWithExtension`) and what the extension last answered: re-renders on a change of the setting, a check, a port change. */
export function useSignerRoute(): RouteSnapshot {
  return useSyncExternalStore(signerRoute.subscribe, signerRoute.snapshot);
}
