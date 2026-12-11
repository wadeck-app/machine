import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTENSION_ID, EXTENSION_PUBLIC_KEY, extensionIdFromPublicKey } from '@wadeck-app/machine-webcrypto';
import { buildManifest, originToMatchPattern } from './manifest.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('originToMatchPattern', () => {
  it('turns an exact web origin into a match pattern', () => {
    expect(originToMatchPattern('http://localhost:5173')).toBe('http://localhost:5173/*');
    expect(originToMatchPattern('https://admin.example.net')).toBe('https://admin.example.net/*');
  });

  it.each(['localhost:5173', 'http://*', 'http://*.example.net', 'http://localhost:5173/x', '<all_urls>', 'file:///x', 'http://', 'ftp://a', ''])('refuses %j', text => {
    expect(() => originToMatchPattern(text)).toThrow(/origin/i);
  });
});

describe('buildManifest', () => {
  const origins = ['http://localhost:5173'];

  it('is an MV3 manifest with the smallest surface: service worker, popup, two permissions, one external origin list, no content script, no host permission', () => {
    const m = buildManifest({ origins, version: '0.1.0' });
    expect(m).toMatchObject({
      manifest_version: 3,
      name: 'Machine signer',
      version: '0.1.0',
      background: { service_worker: 'sw.js', type: 'module' },
      action: { default_popup: 'popup.html' },
      permissions: ['offscreen', 'storage'],
      externally_connectable: { matches: ['http://localhost:5173/*'] },
    });
    expect(m).not.toHaveProperty('content_scripts');
    expect(m).not.toHaveProperty('host_permissions');
    expect(m).not.toHaveProperty('web_accessible_resources');
    expect(m).not.toHaveProperty('content_security_policy');
    expect(m).not.toHaveProperty('key');
  });

  it('refuses to build without an origin: an extension nobody can reach is a config error, said with the fix', () => {
    expect(() => buildManifest({ origins: [], version: '0.1.0' })).toThrow(/at least one origin.*--origin/s);
  });

  it('adds the key field only when given, validated as base64', () => {
    expect(buildManifest({ origins, version: '0.1.0', key: 'QUJD' })).toMatchObject({ key: 'QUJD' });
    expect(() => buildManifest({ origins, version: '0.1.0', key: 'not base64 !!' })).toThrow(/key/);
  });

  it('refuses a version that Chrome would refuse', () => {
    expect(() => buildManifest({ origins, version: 'dev' })).toThrow(/version/);
  });

  it('deduplicates the origins', () => {
    expect(buildManifest({ origins: [...origins, ...origins], version: '0.1.0' }).externally_connectable.matches).toEqual(['http://localhost:5173/*']);
  });
});

describe('icons and build', () => {
  it('declares the four PNG sizes for the extension and the toolbar', () => {
    const m = buildManifest({ origins: ['http://localhost:5173'], version: '0.1.0' }) as { icons: Record<string, string>; action: { default_icon: Record<string, string> } };
    expect(Object.keys(m.icons)).toEqual(['16', '32', '48', '128']);
    expect(m.action.default_icon).toEqual(m.icons);
    for (const path of Object.values(m.icons)) expect(path).toMatch(/\.png$/);
  });

  it('the build copies every icon (real PNG files) next to the manifest and bakes the version into the offscreen bundle', () => {
    const dir = mkdtempSync(join(tmpdir(), 'signer-build-'));
    try {
      execFileSync(process.execPath, [join(root, 'scripts/build.mjs'), '--origin', 'http://localhost:5173', '--out', dir], { stdio: 'pipe' });
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { icons: Record<string, string> };
      for (const [size, path] of Object.entries(manifest.icons)) {
        const png = readFileSync(join(dir, path));
        expect(png.subarray(1, 4).toString()).toBe('PNG');
        expect(png.readUInt32BE(16)).toBe(Number(size));
      }
      expect(readFileSync(join(dir, 'offscreen.js'), 'utf8')).not.toMatch(/getManifest/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the extension id', () => {
  it('the manifest built with the committed key has the id the page is built with', async () => {
    const m = buildManifest({ origins: ['http://localhost:5173'], version: '0.1.0', key: EXTENSION_PUBLIC_KEY });
    expect(await extensionIdFromPublicKey(m.key as string)).toBe(EXTENSION_ID);
  });

  it('the build script always puts the committed key in the manifest (no build can give another id)', () => {
    const script = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8');
    expect(script).toMatch(/key: EXTENSION_PUBLIC_KEY/);
    expect(script).not.toMatch(/--key/);
  });
});
