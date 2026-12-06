import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isReleaseVersion } from '@wadeck-app/shared-cli/ReleaseVersion';
import { UPDATER_BUNDLE_NAME } from './updateScheduling.js';
import { SUPPORTED_PLATFORMS } from './platforms.js';
import { legacyPlatformPackageName } from './legacyLauncher.js';
import { getAppCoreConfigDir } from './appCoreRegistration.js';
import { appCoreStatusView } from './appCoreStatus.js';

// `machine cli self-check` (packaging.md 3.4). Run by node from the NEW install, by the updater, before the update is accepted:
// a failure makes shared-updater restore the previous version. No identity access and no passphrase: it must run unattended.

export interface SelfCheckDeps {
  version: string;
  configDir: string;
  /** The installed package folder (the folder of the bundle): the updater bundle and app-module/ must be there. */
  packageRoot: string;
  /** process.version */
  nodeVersion: string;
  /** `fs.statSync`-shaped: only to look for a platform package left next to the main package (tests inject a failing one). */
  stat?: (path: string) => unknown;
  /** Version the running daemon reports, undefined when none runs; may throw. */
  daemonVersion: () => Promise<string | undefined>;
  /** app-core's config dir (default: where app-core itself looks). Only its existence is looked at. */
  appCoreConfigDir?: string;
}

export interface SelfCheckResult {
  ok: boolean;
  /** `warn`: a check that passed and says something the user should act on (never makes `ok` false, never rolls an update back). */
  checks: { name: string; ok: boolean; detail?: string; warn?: boolean }[];
}

const MIN_NODE_MAJOR = 24;

/** Creates and removes a probe file in `dir`: proves the folder can be created and written, without leaving a trace. */
function probeWritable(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const probe = join(dir, `.self-check-${process.pid}`);
  writeFileSync(probe, '');
  rmSync(probe, { force: true });
}

export async function runSelfCheck(deps: SelfCheckDeps): Promise<SelfCheckResult> {
  const checks: SelfCheckResult['checks'] = [];
  const add = (name: string, ok: boolean, detail?: string, warn?: boolean): void => {
    checks.push({ name, ok, ...(detail === undefined ? {} : { detail }), ...(warn === true ? { warn } : {}) });
  };

  add('version', isReleaseVersion(deps.version), isReleaseVersion(deps.version) ? undefined : `${deps.version} is not a release version (CalVer YYYY.MM.DD-BBB-hash): this is a development build, not an installed release`);

  const major = Number(/^v?(\d+)\./.exec(deps.nodeVersion)?.[1]);
  const nodeOk = Number.isInteger(major) && major >= MIN_NODE_MAJOR;
  add('node', nodeOk, nodeOk ? undefined : `node ${deps.nodeVersion} is too old (or unreadable): machine needs Node ${MIN_NODE_MAJOR} or newer`);

  try {
    probeWritable(deps.configDir);
    add('config-dir', true);
  } catch (e) {
    add('config-dir', false, `the configuration directory ${deps.configDir} cannot be created or written (${(e as Error).message}): check the folder permissions, or set MACHINE_CONFIG_DIR to a writable one`);
  }

  // Files a published install ships next to the bundle. Without the updater the NEXT update could not run (the daemon's spawner returns in silence),
  // without the app-module the admin page is never registered.
  const updater = join(deps.packageRoot, UPDATER_BUNDLE_NAME);
  if (existsSync(updater)) add('updater-bundle', true);
  else add('updater-bundle', false, `${updater} does not exist: this install cannot update itself. Reinstall with \`npm install -g @wadeck-app/machine-cli@latest\``);
  const appModule = join(deps.packageRoot, 'app-module', 'manifest.json');
  if (existsSync(appModule)) add('app-module', true);
  else add('app-module', false, `${appModule} does not exist: the admin page module would never be registered with app-core. Reinstall with \`npm install -g @wadeck-app/machine-cli@latest\``);

  // Whether the admin page module reached app-core: a warning, never a failure (an update must not roll back because app-core is absent). A stale stamp is
  // not reported here: this runs from the NEW install before post-update restarts the daemon, which registers again.
  const appCore = appCoreStatusView({ configDir: deps.configDir, version: deps.version, appCoreConfigDir: deps.appCoreConfigDir ?? getAppCoreConfigDir() });
  const appCoreProblem = appCore.warn && !(appCore.state === 'ok' && appCore.stale);
  add('app-core-module', true, appCoreProblem ? appCore.line.replace(/^app-core module: /, '') : undefined, appCoreProblem);

  // The unsigned Go launcher of the releases before decision 126 is no longer used. Its platform package installed on its own (a top-level copy of an older
  // global install) is not removed by an update of the main package: a warning with the command, never a failure, nothing deleted here.
  const scope = dirname(deps.packageRoot);
  const stat = deps.stat ?? statSync;
  for (const key of SUPPORTED_PLATFORMS) {
    const name = legacyPlatformPackageName(key);
    const folder = join(scope, name.slice(name.indexOf('/') + 1));
    try {
      stat(folder);
      add(`leftover-platform-package ${name}`, true, `${name} is still installed at ${folder}: it holds the old unsigned machine executable, which machine no longer uses and a company MDM can flag. Fix: npm uninstall -g ${name}`, true);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') continue;
      add(`leftover-platform-package ${name}`, true, `could not look for the old package ${name} at ${folder}: ${(e as Error).message}. Fix: check the permissions of that folder, then run: machine cli self-check`, true);
    }
  }

  // Information only: the daemon still runs the previous version at this point (post-update restarts it).
  try {
    const running = await deps.daemonVersion();
    add(running === undefined ? 'daemon: not running' : `daemon: running v${running}`, true);
  } catch (e) {
    add(`daemon: not queried (${(e as Error).message})`, true);
  }

  return { ok: checks.every((c) => c.ok), checks };
}
