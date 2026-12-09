// Builds the unpacked extension folder: node scripts/build.mjs --origin http://localhost:<port> [--origin ...] [--out <dir>]
// Nothing is loaded into a browser by this script: the user loads the folder from chrome://extensions (Developer mode, Load unpacked) himself.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from '../src/manifest.ts';
// The committed public key: the manifest always carries it, so the unpacked id is the same on every machine and equals EXTENSION_ID of the page.
import { EXTENSION_ID, EXTENSION_PUBLIC_KEY } from '../../machine-webcrypto/src/signer/extensionKey.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

function parseArgs(argv) {
  const out = { origins: [], out: join(root, 'dist') };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!['--origin', '--out'].includes(flag)) throw new Error(`unknown argument "${flag}": use --origin <origin> (repeatable), --out <dir>`);
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (flag === '--origin') out.origins.push(value);
    if (flag === '--out') out.out = resolve(value);
    i++;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
// Throws with the fix when there is no origin: no silent default.
const manifest = buildManifest({ origins: args.origins, version, key: EXTENSION_PUBLIC_KEY });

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
});
copyFileSync(join(root, 'src/glue/popup.html'), join(args.out, 'popup.html'));
copyFileSync(join(root, 'src/glue/offscreen.html'), join(args.out, 'offscreen.html'));
writeFileSync(join(args.out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`built ${args.out} (extension id ${EXTENSION_ID}; load it unpacked from chrome://extensions; the page origins allowed: ${args.origins.join(', ')})`);
