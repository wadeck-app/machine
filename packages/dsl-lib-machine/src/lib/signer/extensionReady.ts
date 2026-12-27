import { checkExtensionCoverage, type Coverage } from './extensionCoverage.js';
import type { RouteSnapshot } from './signerRoute.js';

/** Does the answering extension sign every document the page can ask for (or `needs`)? Judged from its `status` before any click; ok while nothing answered (the other states say that). */
export function extensionCoverageIn(route: RouteSnapshot, needs?: readonly string[]): Coverage {
  if (route.detection?.state !== 'present') {
    return { kind: 'ok' };
  }
  return checkExtensionCoverage(route.detection.status, route.expectedVersion, needs, route.refusedDomains);
}

/** The extension answered, is paired, and is not older than the page: a click can go to its window. The ONE definition every Sign button and auto-sign reads. */
export const extensionUsableIn = (route: RouteSnapshot): boolean => route.detection?.state === 'present' && route.detection.status?.paired !== false && extensionCoverageIn(route).kind === 'ok';

/** The extension route is ON and the extension is usable (locked or not: its own window asks for the passphrase when it is locked). */
export const extensionReadyIn = (route: RouteSnapshot): boolean => route.enabled && extensionUsableIn(route);
