import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';

// The extension routes of a dev scenario (GET /extension-install, POST /extension-refresh): the real ones read and REWRITE the extension folder of the machine, which a scenario
// must never do. BROWSER-SAFE. The state lives in a closure: pressing "Update the extension" changes the build the folder holds, like the real route.

export interface ExtensionMockState {
  /** The build the folder holds at the start (undefined: no folder yet). */
  installed: string | undefined;
  /** The build the page needs (what the real module computes from the repository or the prebuilt extension). */
  expected: string;
  canRefresh: boolean;
}

const FOLDER = 'C:\\Users\\scenario\\.config\\machine\\signer-extension';
const NO_BUILD = 'this install ships no prebuilt extension and no machine repository is next to the module, so the extension folder cannot be rebuilt from here. Fix: update machine (run `machine cli update`, then reload this page); if it keeps happening, reinstall machine';

export function extensionInstallRoutes(seed: ExtensionMockState): MockRoutes {
  let installed = seed.installed;
  return {
    [`GET ${MODULE_PREFIX}/extension-install`]: () => ({
      status: 200,
      body: { outFolder: FOLDER, expectedVersion: seed.expected, ...(installed !== undefined ? { installedVersion: installed } : {}), canRefresh: seed.canRefresh, ...(seed.canRefresh ? {} : { refreshProblem: NO_BUILD }) },
      delayMs: 100,
    }),
    // The real route starts Chrome on the machine and answers a page of one line: a scenario answers the same line and starts nothing.
    [`GET ${MODULE_PREFIX}/extension-open`]: () => ({ status: 200, body: 'Scenario: Chrome was NOT started (the real module would have opened the extensions page). You can close this tab.' }),
    [`POST ${MODULE_PREFIX}/extension-refresh`]: (req) => {
      const origin = typeof req.body === 'object' && req.body !== null ? (req.body as { origin?: unknown }).origin : undefined;
      if (typeof origin !== 'string' || !/^https?:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/.test(origin)) {
        return { status: 400, body: { status: 400, kind: 'bad_origin', error: 'the page did not send its address as an exact web origin: reload the page and try again', message: 'the page did not send its address as an exact web origin: reload the page and try again' } };
      }
      if (!seed.canRefresh) return { status: 409, body: { status: 409, kind: 'no_extension_build', error: NO_BUILD, message: NO_BUILD } };
      const previous = installed;
      installed = seed.expected;
      return { status: 200, body: { ok: true, folder: FOLDER, version: seed.expected, ...(previous !== undefined ? { previousVersion: previous } : {}), source: 'prebuilt' }, delayMs: 900 };
    },
  };
}
