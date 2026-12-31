import { DOMAINS_BEFORE_THE_LIST, EXTENSION_ID, SIGNER_DOMAINS, unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { createChromePort, type ChromeLike } from './chromePort.js';
import { FAKE_EXTENSION_VERSION, createFakeExtensionPort, type FakeBehavior, type FakeExtension } from './fakePort.js';
import { PortError, type Detection, type ExtensionPort } from './port.js';
import { appFetcher } from '../shellApi.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// Which route signs: the page passphrase or the signer extension (`signOnlyWithExtension`: ON by default when the extension is installed and paired). One module-level store, like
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
  /** The fake is an extension OLDER than the page (no domain list, signs only the old domains). Read at every call: flip it to false and press Check again to play the Reload click. */
  outdated?: boolean;
  /** The fake is installed but not paired with this page: the Pair button shows (MACH-242 scenario of a machine in policy mode local). */
  unpaired?: boolean;
  /** The fake is the CURRENT build with the whole list but its status carries no `clockBound` (an extension older than MACH-240): the page must call it outdated. */
  noClockBound?: boolean;
}

/** The build the fake reports in an `outdated` scenario. */
export const OUTDATED_SCENARIO_VERSION = '2026.12.18-300-aaaaaaaa';

/** What the fake extension of a scenario reports and signs, from the scenario in force now. */
export function scenarioBehavior(s: ScenarioSigner): Pick<FakeBehavior, 'extVersion' | 'domains' | 'signs' | 'clockBound'> & Partial<Pick<FakeBehavior, 'paired'>> {
  const clockBound = s.noClockBound !== true;
  const build = s.outdated === true ? { extVersion: OUTDATED_SCENARIO_VERSION, domains: undefined, signs: [...DOMAINS_BEFORE_THE_LIST], clockBound } : { extVersion: FAKE_EXTENSION_VERSION, domains: [...SIGNER_DOMAINS], signs: undefined, clockBound };
  return s.unpaired === true ? { ...build, paired: false } : build;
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
  /** The build the extension FOLDER holds right now (its manifest), undefined when unknown: after a refresh it is newer than what the loaded extension reports until it is reloaded. */
  installedVersion: string | undefined;
  /** The module can refresh the extension folder itself (a prebuilt extension or the repository is there). False with `refreshProblem` when not, or when the module is too old to say. */
  canRefresh: boolean;
  refreshProblem: string | undefined;
  /** The "Update the extension" button is running. */
  refreshing: boolean;
  /** The build the folder holds after the last successful refresh in this page; undefined before one. */
  refreshedTo: string | undefined;
  /** Why the last refresh failed (cause and fix, the module's words). */
  refreshError: string | undefined;
  /** Domains an extension answered `unknown-domain` for: missing whatever `status` said, until the next check. */
  refusedDomains: string[];
}

/** undefined: not read from storage yet. */
let enabledSetting: boolean | null | undefined;
let port: ExtensionPort | null = null;
/** A port was handed in (`setPort`): an extension stands behind it. */
let portGiven = false;
let scenarioCache: { key: string; port: ExtensionPort } | null = null;
let detection: Detection | null = null;
let checking = false;
let extensionFolder: string | undefined;
let repoRoot: string | undefined;
let installProblem: string | undefined;
let expectedVersion: string | undefined;
let versionProblem: string | undefined;
let installedVersion: string | undefined;
let canRefresh = false;
let refreshProblem: string | undefined;
let refreshing = false;
let refreshedTo: string | undefined;
let refreshError: string | undefined;
let refusedDomains: string[] = [];
let installLoad: Promise<void> | null = null;
let snap: RouteSnapshot | null = null;
// The scenario in force when `detection` was read: another scenario (the dev dock) starts from a fresh check.
let seenScenario = '';
const listeners = new Set<() => void>();

function scenario(): ScenarioSigner | undefined {
  const v: unknown = Reflect.get(globalThis, SCENARIO_GLOBAL);
  return typeof v === 'object' && v !== null && ((v as ScenarioSigner).mode === 'absent' || (v as ScenarioSigner).mode === 'present') ? (v as ScenarioSigner) : undefined;
}

/** What the person chose: '1' on, '0' off; null: never chose, the default applies. */
function readSetting(): boolean | null {
  if (enabledSetting === undefined) {
    let stored: string | null = null;
    try {
      stored = typeof window === 'undefined' ? null : window.localStorage.getItem(SETTING_KEY);
    } catch {
      // No storage: nothing was chosen.
    }
    enabledSetting = stored === '1' ? true : stored === '0' ? false : null;
  }
  return enabledSetting;
}

/**
 * ON by default when the extension is installed and paired. Before it answered: ON when it may be there (Chrome gives a page `chrome.runtime.sendMessage` only for
 * an extension that accepts it), so that the passphrase field never shows by surprise. An extension that fails to answer counts as there: the dialog says why.
 */
function defaultEnabled(): boolean {
  if (detection === null) {
    return portGiven || (Reflect.get(globalThis, 'chrome') as ChromeLike | undefined)?.runtime?.sendMessage !== undefined;
  }
  return detection.state !== 'absent' && !(detection.state === 'present' && detection.status?.paired === false);
}

function publish(): void {
  snap = null;
  for (const l of Array.from(listeners)) l();
}

/** A dev scenario's extension: absent, or a fake that holds the scenario key (unlocked from the mocked key route, in the closure of the fake only). */
function scenarioPort(s: ScenarioSigner): ExtensionPort {
  const key = `${s.mode}:${s.passphrase ?? ''}`;
  if (scenarioCache?.key === key) {
    return scenarioCache.port;
  }
  let made: ExtensionPort;
  if (s.mode === 'absent') {
    const absent = { send: () => Promise.reject(new PortError('no-extension', 'scenario: no extension')), detect: async (): Promise<Detection> => ({ state: 'absent', code: 'no-extension', reason: new PortError('no-extension', 'scenario').message }) };
    made = absent;
  } else {
    let real: Promise<FakeExtension> | null = null;
    // The scenario can change under a cached port (the `outdated` flip): the behavior is set from the scenario in force at every call.
    const init = async (): Promise<FakeExtension> => {
      const fake = await create();
      // `paired` is the state of the pairing, set once when the fake is made: re-applying it here would undo a Pair at the next call.
      const { paired: _initial, ...flips } = scenarioBehavior(scenario() ?? s);
      Object.assign(fake.behavior, flips);
      return fake;
    };
    const create = (): Promise<FakeExtension> => {
      real ??= (async () => {
        const answer = (await appFetcher('GET /api/modules/machine/admin-key')) as { file?: unknown };
        if (typeof answer?.file !== 'string' || s.passphrase === undefined) {
          throw new PortError('chrome-error', 'scenario: no key file or no scenario passphrase');
        }
        const unlocked = await unlockAdminKey(answer.file, s.passphrase, { extractable: false });
        return createFakeExtensionPort({ key: { privateKey: unlocked.privateKey, publicKey: unlocked.publicKey }, behavior: scenarioBehavior(s) });
      })();
      return real;
    };
    made = { send: async (m, o) => (await init()).send(m, o), detect: async () => (await init()).detect() };
  }
  scenarioCache = { key, port: made };
  return made;
}

export const signerRoute = {
  /** `signOnlyWithExtension` is on: what the person chose, else the default (`defaultEnabled`). A dev scenario forces it on. */
  enabled(): boolean {
    return scenario() !== undefined || (readSetting() ?? defaultEnabled());
  },
  setEnabled(on: boolean): void {
    enabledSetting = on;
    try {
      window.localStorage.setItem(SETTING_KEY, on ? '1' : '0');
    } catch {
      // The setting still holds for this page; it is just not kept for the next one.
    }
    detection = null;
    publish();
  },
  /** The port in use: a scenario's, the one given by `setPort`, or the real chrome port. */
  port(): ExtensionPort {
    const s = scenario();
    if (s !== undefined) {
      return scenarioPort(s);
    }
    port ??= createChromePort(EXTENSION_ID, Reflect.get(globalThis, 'chrome') as ChromeLike | undefined);
    return port;
  },
  setPort(next: ExtensionPort | null): void {
    port = next;
    portGiven = next !== null;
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
        const answer = (await appFetcher('GET /api/modules/machine/extension-install')) as { outFolder?: unknown; repoRoot?: unknown; expectedVersion?: unknown; versionProblem?: unknown; installedVersion?: unknown; canRefresh?: unknown; refreshProblem?: unknown } | null;
        if (typeof answer?.outFolder !== 'string' || answer.outFolder === '') {
          throw new Error('the answer has no outFolder');
        }
        extensionFolder = answer.outFolder;
        repoRoot = typeof answer.repoRoot === 'string' && answer.repoRoot !== '' ? answer.repoRoot : undefined;
        installProblem = undefined;
        installedVersion = typeof answer.installedVersion === 'string' && answer.installedVersion !== '' ? answer.installedVersion : undefined;
        canRefresh = answer.canRefresh === true;
        // A module that says nothing about it is an older module: said, never assumed able.
        refreshProblem = canRefresh ? undefined : typeof answer.refreshProblem === 'string' ? answer.refreshProblem : 'the machine module does not say whether it can refresh the extension (older module?): update machine, then press Check again';
        expectedVersion = typeof answer.expectedVersion === 'string' && answer.expectedVersion !== '' ? answer.expectedVersion : undefined;
        // A module that gives neither the version nor the reason is an older module: said, not silent.
        versionProblem = typeof answer.versionProblem === 'string' ? answer.versionProblem : expectedVersion === undefined ? 'the machine module does not say which extension version it expects (older module?): update it' : undefined;
      } catch (e) {
        installProblem = `the machine module did not say where to install (${getErrorMessage(e)}); check that the module is running and up to date`;
      }
      publish();
    })();
    return installLoad;
  },
  /**
   * The "Update the extension" button: the machine module rewrites the extension folder itself (no terminal). The page sends its own origin (the only page the build lets talk to the extension).
   * The extension must still be reloaded by the person at chrome://extensions: the answer only says which build the folder holds now.
   */
  async refreshExtension(): Promise<void> {
    refreshing = true;
    refreshError = undefined;
    publish();
    try {
      const answer = (await appFetcher('POST /api/modules/machine/extension-refresh', undefined, { origin: window.location.origin }, { 'x-machine-module': '1' })) as { version?: unknown } | null;
      if (typeof answer?.version !== 'string' || answer.version === '') {
        throw new Error('the machine module answered but did not say which build the folder now holds: update machine and try again');
      }
      refreshedTo = answer.version;
      installedVersion = answer.version;
    } catch (e) {
      refreshedTo = undefined;
      refreshError = getErrorMessage(e);
    } finally {
      refreshing = false;
      publish();
    }
  },
  /** An extension answered `unknown-domain` for this domain: the page treats the build as outdated for it until the next check. */
  reportRefusedDomain(domain: string): void {
    if (!refusedDomains.includes(domain)) {
      refusedDomains = [...refusedDomains, domain];
    }
    publish();
  },
  /** Asks the module again (the sources may have changed since the page was opened): the "Check again" button. */
  refreshInstall(): Promise<void> {
    installLoad = null;
    return signerRoute.loadInstall();
  },
  /** Asks the extension `status` again (the "Check again" button, and the first check of a dialog). No page reload. */
  async check(): Promise<Detection> {
    checking = true;
    refusedDomains = [];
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
    snap ??= { enabled: signerRoute.enabled(), detection, checking, extensionFolder, repoRoot, installProblem, expectedVersion, versionProblem, installedVersion, canRefresh, refreshProblem, refreshing, refreshedTo, refreshError, refusedDomains };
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
    enabledSetting = undefined;
    port = null;
    portGiven = false;
    scenarioCache = null;
    detection = null;
    checking = false;
    extensionFolder = undefined;
    repoRoot = undefined;
    installProblem = undefined;
    installLoad = null;
    expectedVersion = undefined;
    versionProblem = undefined;
    installedVersion = undefined;
    canRefresh = false;
    refreshProblem = undefined;
    refreshing = false;
    refreshedTo = undefined;
    refreshError = undefined;
    refusedDomains = [];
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
