import { describe, expect, it } from 'vitest';
import { buildManifest, originToMatchPattern } from './manifest.js';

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
