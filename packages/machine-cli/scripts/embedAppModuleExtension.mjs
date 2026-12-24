// Embeds the prebuilt signer extension into the module: builds it with the REAL build script (scripts/build.mjs of machine-signer-extension, so the manifest, the id key and the
// version stay ONE source) for a placeholder page origin, and writes src/backend/extensionEmbedded.generated.ts. The module patches the origin when the page asks for the
// refresh. Usage: node scripts/embedAppModuleExtension.mjs [--out <file>] [--build-version <CalVer>] | --reset
// `--reset` writes the "nothing embedded" stub back (a source checkout never keeps a stale build).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const moduleDir = resolve(here, '..', '..', 'app-module-machine');
const buildScript = resolve(moduleDir, '..', 'machine-signer-extension', 'scripts', 'build.mjs');
const PLACEHOLDER_ORIGIN = 'http://placeholder.invalid';

const HEADER = `import type { EmbeddedExtension } from './extensionRefresh.js';

// The prebuilt signer extension that ships INSIDE the module. This committed file is the "nothing embedded" stub: \`npm run bundle\` (scripts/bundleAppModule.mjs) overwrites it with the
// real build for the packaging and puts this stub back afterwards, so a source checkout never holds a stale build. Do not edit by hand.
`;
const STUB = `${HEADER}export const EMBEDDED_EXTENSION: EmbeddedExtension | undefined = undefined;\n`;

function fail(message) {
  process.stderr.write(`[fail] ${message}\n`);
  process.exit(1);
}

function walk(root, rel = '') {
  const found = [];
  for (const name of readdirSync(join(root, rel)).sort()) {
    const child = rel === '' ? name : `${rel}/${name}`;
    if (statSync(join(root, child)).isDirectory()) found.push(...walk(root, child));
    else found.push(child);
  }
  return found;
}

let out = resolve(moduleDir, 'src', 'backend', 'extensionEmbedded.generated.ts');
let buildVersion;
let reset = false;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--reset') reset = true;
  else if (args[i] === '--out' || args[i] === '--build-version') {
    const flag = args[i];
    const value = args[++i];
    if (value === undefined || value.startsWith('--')) fail(`${flag} needs a value`);
    if (flag === '--out') out = resolve(value);
    else buildVersion = value;
  } else fail(`unknown argument "${args[i]}": usage: node scripts/embedAppModuleExtension.mjs [--out <file>] [--build-version <CalVer>] | --reset`);
}

if (reset) {
  writeFileSync(out, STUB);
  process.stdout.write(`embedAppModuleExtension: ${out} is the stub again (nothing embedded)\n`);
} else {
  const folder = mkdtempSync(join(tmpdir(), 'machine-embed-ext-'));
  try {
    try {
      execFileSync(process.execPath, [buildScript, '--origin', PLACEHOLDER_ORIGIN, '--out', folder, ...(buildVersion !== undefined ? ['--build-version', buildVersion] : [])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      fail(`the build of the extension failed: ${e.stderr?.toString().trim() || e.message}. Fix: run npm ci at the repository root and build from a git checkout with its history (the version is computed from it), or pass --build-version <date>-<counter>-<hash8>`);
    }
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
    if (typeof manifest.version_name !== 'string') fail('the built manifest has no version_name: the build script changed, fix embedAppModuleExtension.mjs');
    const files = {};
    for (const name of walk(folder)) if (name !== 'manifest.json') files[name] = readFileSync(join(folder, name)).toString('base64');
    const body = `${HEADER}export const EMBEDDED_EXTENSION: EmbeddedExtension | undefined = ${JSON.stringify({ version: manifest.version_name, manifest, files }, null, 1)};\n`;
    writeFileSync(out, body);
    process.stdout.write(`embedAppModuleExtension: ${Object.keys(files).length} files, version ${manifest.version_name}, written to ${out}\n`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
