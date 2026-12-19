import type { RouteSnapshot } from './signerRoute.js';

/** The extension route is ON and the extension answered, paired (locked or not: its own window asks for the passphrase when it is locked). */
export const extensionReadyIn = (route: RouteSnapshot): boolean => route.enabled && route.detection?.state === 'present' && route.detection.status?.paired !== false;
