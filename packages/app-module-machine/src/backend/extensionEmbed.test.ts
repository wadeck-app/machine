import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { refreshExtension, type EmbeddedExtension } from './extensionRefresh.js';

// What packaging embeds is what the real build script makes: the prebuilt extension, patched with a page origin by the module, is the same folder as a direct build for that origin.
// Runs the real build twice (esbuild, about a second each), with a fixed version so it needs no git history.

const here = dirname(fileURLToPath(import.meta.url));
const embedScript = resolve(here, '..', '..', '..', 'machine-cli', 'scripts', 'embedAppModuleExtension.mjs');
const buildScript = resolve(here, '..', '..', '..', 'machine-signer-extension', 'scripts', 'build.mjs');
const VERSION = '2026.12.24-1-00000000';
const ORIGIN = 'http://127.0.0.1:4860';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-embed-test-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function files(root: string, rel = ''): string[] {
  return readdirSync(join(root, rel)).sort().flatMap((n) => (statSync(join(root, rel, n)).isDirectory() ? files(root, `${rel}${n}/`) : [`${rel}${n}`]));
}

describe('the embedded extension', () => {
  it('after the module patches the origin, the folder is the same as a direct build for that origin (same files, bytes, manifest)', async () => {
    const generated = join(dir, 'embedded.generated.ts');
    execFileSync(process.execPath, [embedScript, '--out', generated, '--build-version', VERSION], { encoding: 'utf8', windowsHide: true });
    const text = readFileSync(generated, 'utf8');
    expect(text).toContain(VERSION);
    // The generated file is plain data: evaluate it without the type import.
    const data = JSON.parse(text.slice(text.indexOf('= {') + 2, text.lastIndexOf(';'))) as EmbeddedExtension;
    expect(data.version).toBe(VERSION);

    const config = join(dir, 'config');
    const result = await refreshExtension(config, ORIGIN, { embedded: data });
    const direct = join(dir, 'direct');
    execFileSync(process.execPath, [buildScript, '--origin', ORIGIN, '--out', direct, '--build-version', VERSION], { encoding: 'utf8', windowsHide: true });

    expect(files(result.folder)).toEqual(files(direct));
    for (const name of files(direct)) {
      if (name !== 'manifest.json') {
        expect(readFileSync(join(result.folder, name)).equals(readFileSync(join(direct, name))), name).toBe(true);
      }
    }
    expect(JSON.parse(readFileSync(join(result.folder, 'manifest.json'), 'utf8'))).toEqual(JSON.parse(readFileSync(join(direct, 'manifest.json'), 'utf8')));
    expect(pathToFileURL(result.folder).href).toBeTruthy();
  });

  it('the committed file is the stub (nothing embedded): a source checkout never carries a build', () => {
    const committed = readFileSync(join(here, 'extensionEmbedded.generated.ts'), 'utf8');
    expect(committed).toMatch(/EMBEDDED_EXTENSION: EmbeddedExtension \| undefined = undefined;/);
  });
});
