import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { EXTENSION_BUILD_SCRIPT, EXTENSION_OUT_DIRNAME } from './extensionInstall.js';

// The "Update the extension" button of the pages: the module rewrites `<configDir>/signer-extension` itself, so nobody opens a terminal. Two sources:
//  - the PREBUILT extension that ships inside the module (built once at packaging by scripts/embedExtension.mjs from the same build.mjs, with a placeholder page origin);
//    the manifest is patched here with the origin of the page that asked, nothing else changes (id key, version);
//  - in a dev checkout, the repository itself: the real build script, so a source edit is picked up at once.
// What cannot be done from here (Chrome forces it): the Reload click on chrome://extensions. The answer says which build the folder holds so the page can say it.

export interface EmbeddedExtension {
  /** The CalVer of the build (`<date>-<counter>-<hash8>`), the one the build script computed. */
  version: string;
  /** The manifest of the build, with a placeholder origin in `externally_connectable.matches`. */
  manifest: Record<string, unknown>;
  /** Every other file of the folder, by relative POSIX path, as base64 text. */
  files: Record<string, string>;
}

export interface BuildRequest {
  repoRoot: string;
  out: string;
  origins: string[];
}

export interface RefreshDeps {
  embedded?: EmbeddedExtension | undefined;
  /** The repository root, when the module runs from a checkout of it. */
  repoRoot?: string | undefined;
  /** Runs the real build; default: `node scripts/build.mjs` of the repository. */
  runBuild?: (request: BuildRequest) => Promise<void>;
}

export class ExtensionRefreshError extends Error {
  constructor(
    readonly status: number,
    readonly kind: 'bad_origin' | 'no_extension_build' | 'prebuilt_damaged' | 'build_failed' | 'write_failed',
    message: string,
  ) {
    super(message);
    this.name = 'ExtensionRefreshError';
  }
}

export interface RefreshResult {
  ok: true;
  folder: string;
  /** The build the folder holds now. */
  version: string;
  /** The build it held before (undefined: the folder was empty or had no readable build). */
  previousVersion?: string;
  source: 'prebuilt' | 'repository';
}

const ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/;
const NO_BUILD = 'this install ships no prebuilt extension and no machine repository is next to the module, so the extension folder cannot be rebuilt from here. Fix: update machine (run `machine cli update`, then reload this page); if it keeps happening, reinstall machine';

/** Can the module rebuild the folder, and if not, the cause and the fix (shown by the page instead of a dead button). */
export function refreshAbility(deps: Pick<RefreshDeps, 'embedded' | 'repoRoot'>): { canRefresh: true } | { canRefresh: false; refreshProblem: string } {
  return deps.repoRoot !== undefined || deps.embedded !== undefined ? { canRefresh: true } : { canRefresh: false, refreshProblem: NO_BUILD };
}

function readManifest(folder: string): Record<string, unknown> | undefined {
  const path = join(folder, 'manifest.json');
  if (!existsSync(path)) {
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`${path} is not valid JSON (${e instanceof Error ? e.message : String(e)}): refresh the extension folder from the page, or delete the folder and load it again`);
  }
}

/** The build the extension folder holds (its manifest `version_name`), undefined when there is no folder or no readable build. A damaged manifest throws. */
export function installedExtensionVersion(folder: string): string | undefined {
  const name = readManifest(folder)?.['version_name'];
  return typeof name === 'string' && name !== '' ? name : undefined;
}

function matchesOf(manifest: Record<string, unknown> | undefined): string[] {
  const list = (manifest?.['externally_connectable'] as { matches?: unknown } | undefined)?.matches;
  return Array.isArray(list) ? list.filter((m): m is string => typeof m === 'string') : [];
}

const defaultBuild = (request: BuildRequest): Promise<void> =>
  new Promise((resolveBuild, reject) => {
    const script = join(request.repoRoot, EXTENSION_BUILD_SCRIPT);
    const args = [script, ...request.origins.flatMap((o) => ['--origin', o]), '--out', request.out];
    execFile(process.execPath, args, { windowsHide: true, cwd: request.repoRoot, maxBuffer: 4_000_000 }, (error, stdout, stderr) => {
      if (error === null) {
        resolveBuild();
      } else {
        reject(new Error(`${stderr.trim() || stdout.trim() || error.message}`.slice(0, 800)));
      }
    });
  });

function listFiles(root: string, rel = ''): string[] {
  const found: string[] = [];
  for (const name of readdirSync(join(root, rel))) {
    const child = rel === '' ? name : `${rel}/${name}`;
    if (statSync(join(root, child)).isDirectory()) {
      found.push(...listFiles(root, child));
    } else {
      found.push(child);
    }
  }
  return found;
}

function refreshFromPrebuilt(out: string, origins: string[], embedded: EmbeddedExtension): void {
  const damaged = (why: string) => new ExtensionRefreshError(500, 'prebuilt_damaged', `the prebuilt extension of this module is damaged (${why}). Fix: update machine (\`machine cli update\`), or reinstall it`);
  if (typeof embedded.manifest['version_name'] !== 'string' || !isRecord(embedded.manifest['externally_connectable'])) {
    throw damaged('its manifest has no version or no allowed pages');
  }
  const root = resolve(out);
  const planned = new Map<string, Buffer>();
  for (const [name, data] of Object.entries(embedded.files)) {
    const target = resolve(root, name);
    if (name === 'manifest.json' || name.includes('\\') || !target.startsWith(root + sep)) {
      throw damaged(`the file name "${name.slice(0, 60)}" is not allowed`);
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      throw damaged(`the file ${name} is not base64 text`);
    }
    planned.set(name, Buffer.from(data, 'base64'));
  }
  const manifest = { ...embedded.manifest, externally_connectable: { matches: origins.map((o) => `${o}/*`) } };
  try {
    mkdirSync(root, { recursive: true });
    for (const [name, data] of planned) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), data);
    }
    // The files of the old build that the new one does not have go away; the manifest is written LAST, so an interrupted refresh keeps the old manifest.
    for (const old of listFiles(root)) if (old !== 'manifest.json' && !planned.has(old)) {
      rmSync(join(root, old), { force: true });
    }
    writeFileSync(join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  } catch (e) {
    throw new ExtensionRefreshError(500, 'write_failed', `could not write the extension folder ${root} (${e instanceof Error ? e.message : String(e)}). Fix: check that the folder is writable and that no program holds its files open, then press Update the extension again`);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Rewrites `<configDir>/signer-extension` with the current extension, allowed to talk to `origin` (the page that asked) and to every page it already allowed. Throws an
 * `ExtensionRefreshError` (status, kind, cause and fix) and writes nothing when it cannot.
 */
export async function refreshExtension(configDir: string, origin: string, deps: RefreshDeps): Promise<RefreshResult> {
  if (typeof origin !== 'string' || !ORIGIN.test(origin)) {
    throw new ExtensionRefreshError(400, 'bad_origin', `"${String(origin).slice(0, 60)}" is not an exact web origin: the page must send its address like http://127.0.0.1:4860 (no path). Reload the page and try again`);
  }
  if (deps.repoRoot === undefined && deps.embedded === undefined) {
    throw new ExtensionRefreshError(409, 'no_extension_build', NO_BUILD);
  }
  const out = resolve(join(configDir, EXTENSION_OUT_DIRNAME));
  let before: Record<string, unknown> | undefined;
  try {
    before = readManifest(out);
  } catch {
    // A damaged manifest of the old build is replaced by this refresh: nothing to keep from it.
    before = undefined;
  }
  const previous = before?.['version_name'];
  const origins = [...new Set([...matchesOf(before).map((m) => m.replace(/\/\*$/, '')).filter((o) => ORIGIN.test(o)), origin])];
  let source: RefreshResult['source'];
  if (deps.repoRoot !== undefined) {
    source = 'repository';
    try {
      await (deps.runBuild ?? defaultBuild)({ repoRoot: deps.repoRoot, out, origins });
    } catch (e) {
      throw new ExtensionRefreshError(500, 'build_failed', `the build of the extension failed in ${deps.repoRoot}: ${e instanceof Error ? e.message : String(e)}. Fix: read the message above (git and node must work in that folder), then press Update the extension again`);
    }
  } else {
    source = 'prebuilt';
    refreshFromPrebuilt(out, origins, deps.embedded as EmbeddedExtension);
  }
  const version = installedExtensionVersion(out);
  if (version === undefined) {
    throw new ExtensionRefreshError(500, 'write_failed', `the refresh ran but ${out} holds no readable build (no version in its manifest): press Update the extension again; if it repeats, report it`);
  }
  return { ok: true, folder: out, version, ...(typeof previous === 'string' ? { previousVersion: previous } : {}), source };
}
