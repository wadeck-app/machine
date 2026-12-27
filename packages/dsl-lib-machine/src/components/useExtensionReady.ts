import { useEffect } from 'react';
import { extensionReadyIn } from '../lib/signer/extensionReady.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { useSignerRoute } from './useSignerRoute.js';

/** True when a click can go straight to the extension window (route ON, extension present and paired). Starts the first check by itself when the route is ON and nothing was asked yet. */
export function useExtensionReady(): boolean {
  const route = useSignerRoute();
  useEffect(() => {
    if (route.enabled && route.detection === null && !route.checking) {
      void signerRoute.check();
    }
  }, [route.enabled, route.detection, route.checking]);
  return extensionReadyIn(route);
}
