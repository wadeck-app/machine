import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ExtensionRefreshError, installedExtensionVersion, refreshAbility, refreshExtension, type EmbeddedExtension } from './extensionRefresh.js';

// The module rewrites the extension folder itself (the person never opens a terminal): from the prebuilt extension that ships with the module, or from the repository in a dev checkout.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-refresh-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const b64 = (text: string): string => Buffer.from(text, 'latin1').toString('base64');
const embedded = (version = '2026.12.24-80-bbbbbbbb'): EmbeddedExtension => ({
  version,
  manifest: { manifest_version: 3, name: 'Machine signer', version: '2026.1224.80', version_name: version, key: 'AAAA', externally_connectable: { matches: ['http://placeholder.invalid/*'] } },
  files: { 'sw.js': b64('// sw'), 'popup.html': b64('<html>'), 'icons/icon-16.png': b64('\x89PNG') },
});
const folder = (): string => join(dir, 'signer-extension');
const manifestOf = (): { version_name: string; key: string; externally_connectable: { matches: string[] } } => JSON.parse(readFileSync(join(folder(), 'manifest.json'), 'utf8'));

describe('refreshExtension from the prebuilt extension', () => {
  it('writes every file, the manifest last, with the page origin in place of the placeholder and the same key and version', async () => {
    const r = await refreshExtension(dir, 'http://127.0.0.1:4860', { embedded: embedded() });
    expect(r).toMatchObject({ ok: true, folder: folder(), version: '2026.12.24-80-bbbbbbbb', source: 'prebuilt' });
    expect(readFileSync(join(folder(), 'sw.js'), 'utf8')).toBe('// sw');
    expect(existsSync(join(folder(), 'icons', 'icon-16.png'))).toBe(true);
    expect(manifestOf()).toMatchObject({ version_name: '2026.12.24-80-bbbbbbbb', key: 'AAAA', externally_connectable: { matches: ['http://127.0.0.1:4860/*'] } });
    expect(JSON.stringify(manifestOf())).not.toMatch(/placeholder/);
  });

  it('keeps the origins already allowed in the folder (another port the person uses) and says the build it replaced', async () => {
    mkdirSync(folder(), { recursive: true });
    writeFileSync(join(folder(), 'manifest.json'), JSON.stringify({ version_name: '2026.12.22-66-aaaaaaaa', externally_connectable: { matches: ['http://localhost:5173/*'] } }));
    const r = await refreshExtension(dir, 'http://127.0.0.1:4860', { embedded: embedded() });
    expect(r.previousVersion).toBe('2026.12.22-66-aaaaaaaa');
    expect(manifestOf().externally_connectable.matches).toEqual(['http://localhost:5173/*', 'http://127.0.0.1:4860/*']);
  });

  it('removes a file of the old build that the new one no longer has', async () => {
    mkdirSync(folder(), { recursive: true });
    writeFileSync(join(folder(), 'old-only.js'), 'x');
    await refreshExtension(dir, 'http://127.0.0.1:4860', { embedded: embedded() });
    expect(existsSync(join(folder(), 'old-only.js'))).toBe(false);
  });

  it('refuses an origin that is not an exact web origin, writing nothing', async () => {
    await expect(refreshExtension(dir, 'http://x.test/path', { embedded: embedded() })).rejects.toMatchObject({ kind: 'bad_origin', status: 400 });
    await expect(refreshExtension(dir, 'javascript:alert(1)', { embedded: embedded() })).rejects.toBeInstanceOf(ExtensionRefreshError);
    expect(existsSync(folder())).toBe(false);
  });

  it('refuses with cause and fix when the module ships no prebuilt extension and no repository is next to it', async () => {
    const error = await refreshExtension(dir, 'http://127.0.0.1:4860', {}).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'no_extension_build', status: 409 });
    expect((error as Error).message).toMatch(/no prebuilt extension.*machine cli update/s);
    expect(existsSync(folder())).toBe(false);
  });

  it('a prebuilt that is damaged (a file that is not base64 text, no manifest) is refused loudly', async () => {
    await expect(refreshExtension(dir, 'http://127.0.0.1:4860', { embedded: { ...embedded(), files: { 'sw.js': 'not base64 !!' } } })).rejects.toMatchObject({ kind: 'prebuilt_damaged' });
    await expect(refreshExtension(dir, 'http://127.0.0.1:4860', { embedded: { ...embedded(), manifest: {} } })).rejects.toMatchObject({ kind: 'prebuilt_damaged' });
  });

  it('refuses a file name that leaves the folder', async () => {
    await expect(refreshExtension(dir, 'http://127.0.0.1:4860', { embedded: { ...embedded(), files: { '../evil.js': b64('x') } } })).rejects.toMatchObject({ kind: 'prebuilt_damaged' });
    expect(existsSync(join(dir, 'evil.js'))).toBe(false);
  });
});

describe('refreshExtension in a dev checkout', () => {
  it('runs the real build (all origins, the folder) in preference to the prebuilt one, and reads the version it wrote', async () => {
    const calls: Array<{ repoRoot: string; out: string; origins: string[] }> = [];
    const runBuild = async (a: { repoRoot: string; out: string; origins: string[] }) => {
      calls.push(a);
      mkdirSync(a.out, { recursive: true });
      writeFileSync(join(a.out, 'manifest.json'), JSON.stringify({ version_name: '2026.12.24-81-cccccccc' }));
    };
    const r = await refreshExtension(dir, 'http://127.0.0.1:4860', { repoRoot: 'C:\\repo', runBuild, embedded: embedded() });
    expect(calls).toEqual([{ repoRoot: 'C:\\repo', out: folder(), origins: ['http://127.0.0.1:4860'] }]);
    expect(r).toMatchObject({ source: 'repository', version: '2026.12.24-81-cccccccc' });
  });

  it('a build that fails says so with its output, and claims nothing', async () => {
    const runBuild = async () => {
      throw new Error('esbuild: cannot resolve ./x');
    };
    await expect(refreshExtension(dir, 'http://127.0.0.1:4860', { repoRoot: 'C:\\repo', runBuild })).rejects.toMatchObject({ kind: 'build_failed', status: 500 });
  });
});

describe('refreshAbility and installedExtensionVersion', () => {
  it('can refresh with a prebuilt extension or a repository; otherwise says why', () => {
    expect(refreshAbility({ embedded: embedded() })).toEqual({ canRefresh: true });
    expect(refreshAbility({ repoRoot: 'C:\\repo' })).toEqual({ canRefresh: true });
    const no = refreshAbility({});
    expect(no.canRefresh).toBe(false);
    expect((no as { refreshProblem: string }).refreshProblem).toMatch(/machine cli update/);
  });

  it('reads the build the folder holds, undefined when there is none; a damaged manifest is an error, not a guess', () => {
    expect(installedExtensionVersion(folder())).toBeUndefined();
    mkdirSync(folder(), { recursive: true });
    writeFileSync(join(folder(), 'manifest.json'), JSON.stringify({ version_name: '2026.12.22-66-aaaaaaaa' }));
    expect(installedExtensionVersion(folder())).toBe('2026.12.22-66-aaaaaaaa');
    writeFileSync(join(folder(), 'manifest.json'), '{ not json');
    expect(() => installedExtensionVersion(folder())).toThrow(/manifest\.json.*not valid JSON/);
  });
});
