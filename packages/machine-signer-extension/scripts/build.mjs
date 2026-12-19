// Builds the unpacked extension folder: node scripts/build.mjs --origin http://localhost:<port> [--origin ...] [--out <dir>] [--build-version <CalVer>]
// The version is computed from the sources (git + hash, scripts/sourceVersion.mjs); --build-version replaces it where git is not available.
// Nothing is loaded into a browser by this script: the user loads the folder from chrome://extensions (Developer mode, Load unpacked) himself.
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICONS, LOCKED_ICONS, buildManifest } from '../src/manifest.ts';
import { greyPng } from './greyPng.mjs';
import { manifestVersionOf, parseExtensionVersion } from '../../machine-webcrypto/src/signer/extensionVersion.ts';
import { computeSourceVersion } from './sourceVersion.mjs';
// The committed public key: the manifest always carries it, so the unpacked id is the same on every machine and equals EXTENSION_ID of the page.
import { EXTENSION_ID, EXTENSION_PUBLIC_KEY } from '../../machine-webcrypto/src/signer/extensionKey.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

function parseArgs(argv) {
  const out = { origins: [], out: join(root, 'dist') };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!['--origin', '--out', '--build-version'].includes(flag)) throw new Error(`unknown argument "${flag}": use --origin <origin> (repeatable), --out <dir>, --build-version <CalVer>`);
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (flag === '--origin') out.origins.push(value);
    if (flag === '--out') out.out = resolve(value);
    if (flag === '--build-version') out.buildVersion = value;
    i++;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
// ONE source: the CalVer. The manifest `version` (numbers only, Chrome) and `version_name` (readable) and the version the extension reports are all derived from it.
let extensionVersion = args.buildVersion;
if (extensionVersion !== undefined) {
  if (parseExtensionVersion(extensionVersion) === null) throw new Error(`--build-version "${extensionVersion}" is not an extension version: use <date>-<counter>-<hash8> like 2026.12.19-415-06297457`);
} else {
  extensionVersion = computeSourceVersion(resolve(root, '../..'));
}
// Throws with the fix when there is no origin: no silent default.
const manifest = buildManifest({ origins: args.origins, version: manifestVersionOf(extensionVersion), versionName: extensionVersion, key: EXTENSION_PUBLIC_KEY });

mkdirSync(args.out, { recursive: true });
await build({
  entryPoints: { sw: join(root, 'src/glue/sw.ts'), offscreen: join(root, 'src/glue/offscreen.ts'), popup: join(root, 'src/glue/popup.ts') },
  outdir: args.out,
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  platform: 'browser',
  logLevel: 'info',
  // The package root of machine-webcrypto writes its relative imports with ".js": esbuild resolves them to the .ts files next to them.
  resolveExtensions: ['.ts', '.js'],
  // An offscreen document has no chrome.runtime.getManifest: the version is baked in.
  define: { __EXTENSION_VERSION__: JSON.stringify(extensionVersion) },
});
copyFileSync(join(root, 'src/glue/popup.html'), join(args.out, 'popup.html'));
copyFileSync(join(root, 'src/glue/offscreen.html'), join(args.out, 'offscreen.html'));
// The icons the manifest declares: a missing one is an error here, not a toolbar letter in Chrome.
mkdirSync(join(args.out, 'icons'), { recursive: true });
for (const path of Object.values(ICONS)) {
  if (!existsSync(join(root, path))) throw new Error(`missing ${path}: run node scripts/make-icons.mjs`);
  copyFileSync(join(root, path), join(args.out, path));
}
// The grey "locked" toolbar icons: derived from the normal ones at every build (deterministic), never committed.
for (const [size, path] of Object.entries(LOCKED_ICONS)) writeFileSync(join(args.out, path), greyPng(readFileSync(join(root, ICONS[size]))));
writeFileSync(join(args.out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`built ${args.out} (version ${extensionVersion}; extension id ${EXTENSION_ID}; load it unpacked from chrome://extensions; the page origins allowed: ${args.origins.join(', ')})`);
