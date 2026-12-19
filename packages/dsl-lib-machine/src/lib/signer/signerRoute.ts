import { EXTENSION_ID, unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { createChromePort, type ChromeLike } from './chromePort.js';
import { createFakeExtensionPort } from './fakePort.js';
import { PortError, type Detection, type ExtensionPort } from './port.js';
import { appFetcher } from '../shellApi.js';

// Which route signs: the page passphrase (today, the DEFAULT) or the signer extension (`signOnlyWithExtension`, default OFF). One module-level store, like
// adminKeyHolder, so every dialog and the key chip read the same answer. With the setting ON there is no fallback to the page passphrase: an absent extension
// is a blocking notice (spec browser-signer-extension.md section 6).
//
// The page NEVER holds a passphrase on the extension route: nothing in this file, in the port or in a message can carry one.

/** localStorage key of the setting (a page-side setting for now: the spec keeps it in the extension, E1). */
export const SETTING_KEY = 'machine.signOnlyWithExtension';


/** The global the dev scenarios set to use a fake extension in the real page (no browser extension involved). Dev servers only: the scenario list is not loaded elsewhere. */
export const SCENARIO_GLOBAL = '__MACHINE_SIGNER_SCENARIO__';
export interface ScenarioSigner {
  mode: 'absent' | 'present';
  /** The passphrase of the throwaway scenario key (a published fixture): it lives in the fake extension only, as the one typed in the popup would. */
  passphrase?: string;
}

export interface RouteSnapshot {
  /** `signOnlyWithExtension`. */
  enabled: boolean;
  /** The last answer of the extension; null before the first check. */
  detection: Detection | null;
  checking: boolean;
  /** The folder to build into and load as an unpacked extension (`GET /extension-install`); undefined until the module answered. */
  extensionFolder: string | undefined;
  /** The repository root the module found (absolute), undefined when it did not find one or did not answer. */
  repoRoot: string | undefined;
  /** Why `GET /extension-install` failed (cause and fix); undefined while loading or when it answered. */
  installProblem: string | undefined;
  /** The extension version this page expects (the machine module computed it from the extension sources); undefined when it could not say. */
  expectedVersion: string | undefined;
  /** Why the module could not say the expected version (cause and fix); undefined when it said or did not answer. */
  versionProblem: string | undefined;
}

let enabledSetting: boolean | null = null;
let port: ExtensionPort | null = null;
let scenarioCache: { key: string; port: ExtensionPort } | null = null;
let detection: Detection | null = null;
let checking = false;
let extensionFolder: string | undefined;
let repoRoot: string | undefined;
let installProblem: string | undefined;
let expectedVersion: string | undefined;
let versionProblem: string | undefined;
let installLoad: Promise<void> | null = null;
let snap: RouteSnapshot | null = null;
// The scenario in force when `detection` was read: another scenario (the dev dock) starts from a fresh check.
let seenScenario = '';
const listeners = new Set<() => void>();

function scenario(): ScenarioSigner | undefined {
  const v: unknown = Reflect.get(globalThis, SCENARIO_GLOBAL);
  return typeof v === 'object' && v !== null && ((v as ScenarioSigner).mode === 'absent' || (v as ScenarioSigner).mode === 'present') ? (v as ScenarioSigner) : undefined;
}

function readSetting(): boolean {
  if (enabledSetting === null) {
    try {
      enabledSetting = typeof window !== 'undefined' && window.localStorage.getItem(SETTING_KEY) === '1';
    } catch {
      enabledSetting = false;
    }
  }
  return enabledSetting;
}

function publish(): void {
  snap = null;
  for (const l of Array.from(listeners)) l();
}

/** A dev scenario's extension: absent, or a fake that holds the scenario key (unlocked from the mocked key route, in the closure of the fake only). */
function scenarioPort(s: ScenarioSigner): ExtensionPort {
  const key = `${s.mode}:${s.passphrase ?? ''}`;
  if (scenarioCache?.key === key) return scenarioCache.port;
  let made: ExtensionPort;
  if (s.mode === 'absent') {
    const absent = { send: () => Promise.reject(new PortError('no-extension', 'scenario: no extension')), detect: async (): Promise<Detection> => ({ state: 'absent', code: 'no-extension', reason: new PortError('no-extension', 'scenario').message }) };
    made = absent;
  } else {
    let real: Promise<ExtensionPort> | null = null;
    const init = (): Promise<ExtensionPort> => {
      real ??= (async () => {
        const answer = (await appFetcher('GET /api/modules/machine/admin-key')) as { file?: unknown };
        if (typeof answer?.file !== 'string' || s.passphrase === undefined) throw new PortError('chrome-error', 'scenario: no key file or no scenario passphrase');
        const unlocked = await unlockAdminKey(answer.file, s.passphrase, { extractable: false });
        return createFakeExtensionPort({ key: { privateKey: unlocked.privateKey, publicKey: unlocked.publicKey } });
      })();
      return real;
    };
    made = { send: async (m, o) => (await init()).send(m, o), detect: async () => (await init()).detect() };
  }
  scenarioCache = { key, port: made };
  return made;
}

export const signerRoute = {
  /** `signOnlyWithExtension` is on (a dev scenario forces it on). */
  enabled(): boolean {
    return scenario() !== undefined || readSetting();
  },
  setEnabled(on: boolean): void {
    enabledSetting = on;
    try {
      if (on) window.localStorage.setItem(SETTING_KEY, '1');
      else window.localStorage.removeItem(SETTING_KEY);
    } catch {
      // The setting still holds for this page; it is just not kept for the next one.
    }
    detection = null;
    publish();
  },
  /** The port in use: a scenario's, the one given by `setPort`, or the real chrome port. */
  port(): ExtensionPort {
    const s = scenario();
    if (s !== undefined) return scenarioPort(s);
    port ??= createChromePort(EXTENSION_ID, Reflect.get(globalThis, 'chrome') as ChromeLike | undefined);
    return port;
  },
  setPort(next: ExtensionPort | null): void {
    port = next;
    detection = null;
    publish();
  },
  setExtensionFolder(folder: string | undefined): void {
    extensionFolder = folder;
    publish();
  },
  setRepoRoot(root: string | undefined): void {
    repoRoot = root;
    publish();
  },
  /** Asks the machine module once where to build and load the extension; a failure is kept as `installProblem` (shown by the install steps), never swallowed. */
  loadInstall(): Promise<void> {
    installLoad ??= (async () => {
      try {
        const answer = (await appFetcher('GET /api/modules/machine/extension-install')) as { outFolder?: unknown; repoRoot?: unknown; expectedVersion?: unknown; versionProblem?: unknown } | null;
        if (typeof answer?.outFolder !== 'string' || answer.outFolder === '') throw new Error('the answer has no outFolder');
        extensionFolder = answer.outFolder;
        repoRoot = typeof answer.repoRoot === 'string' && answer.repoRoot !== '' ? answer.repoRoot : undefined;
        installProblem = undefined;
        expectedVersion = typeof answer.expectedVersion === 'string' && answer.expectedVersion !== '' ? answer.expectedVersion : undefined;
        // A module that gives neither the version nor the reason is an older module: said, not silent.
        versionProblem = typeof answer.versionProblem === 'string' ? answer.versionProblem : expectedVersion === undefined ? 'the machine module does not say which extension version it expects (older module?): update it' : undefined;
      } catch (e) {
        installProblem = `the machine module did not say where to install (${e instanceof Error ? e.message : String(e)}); check that the module is running and up to date`;
      }
      publish();
    })();
    return installLoad;
  },
  /** Asks the module again (the sources may have changed since the page was opened): the "Check again" button. */
  refreshInstall(): Promise<void> {
    installLoad = null;
    return signerRoute.loadInstall();
  },
  /** Asks the extension `status` again (the "Check again" button, and the first check of a dialog). No page reload. */
  async check(): Promise<Detection> {
    checking = true;
    publish();
    try {
      detection = await signerRoute.port().detect();
      return detection;
    } finally {
      checking = false;
      publish();
    }
  },
  snapshot(): RouteSnapshot {
    const now = scenario() === undefined ? '' : `${scenario()?.mode}:${scenario()?.passphrase ?? ''}`;
    if (now !== seenScenario) {
      seenScenario = now;
      detection = null;
      snap = null;
    }
    snap ??= { enabled: signerRoute.enabled(), detection, checking, extensionFolder, repoRoot, installProblem, expectedVersion, versionProblem };
    return snap;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Back to the start state (setting off, no port, nothing detected). For tests. */
  reset(): void {
    enabledSetting = null;
    port = null;
    scenarioCache = null;
    detection = null;
    checking = false;
    extensionFolder = undefined;
    repoRoot = undefined;
    installProblem = undefined;
    installLoad = null;
    expectedVersion = undefined;
    versionProblem = undefined;
    seenScenario = '';
    try {
      window.localStorage.removeItem(SETTING_KEY);
    } catch {
      // Nothing to clean.
    }
    Reflect.deleteProperty(globalThis, SCENARIO_GLOBAL);
    listeners.clear();
    publish();
  },
};
