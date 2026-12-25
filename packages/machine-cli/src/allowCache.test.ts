import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PolicyBody, PolicyEntry } from '@wadeck-app/machine-core';
import { acceptAllowView, allowCacheFile, readAllowViews } from './allowCache.js';

// D-LOG-14: the views other machines send of what they allow THIS machine. Prediction data only: newest body.version per sender, atomic file, loud on damage.

const T = '11111111-1111-4111-8111-111111111111';
const OTHER = '33333333-3333-4333-8333-333333333333';
const view = (version: number, command = 'tool-exe push x', target = T): PolicyBody =>
  ({ v: 5, target, version, baseVersion: version - 1, adminKeyId: '0123456789abcdef0123456789abcdef', issuedAt: 1766620800, notBefore: 1766620800, notAfter: 1766620800 + 86400, defaults: [{ shell: 'sh', command } as PolicyEntry], peers: {}, aliases: [{ name: 'tool', text: 'tool-exe' }] }) as PolicyBody;
const bytes = (v: unknown): Uint8Array => gzipSync(JSON.stringify(v));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-allowcache-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('allow cache', () => {
  it('no file is no view (not an error)', () => {
    expect(readAllowViews(dir)).toEqual({});
  });

  it('accepts a long list (190 entries, 20 KiB unpacked)', () => {
    const big = { ...view(2), defaults: Array.from({ length: 190 }, (_, i) => ({ shell: 'sh', command: `command-number-${i} --with --some --flags` }) as PolicyEntry) };
    expect(acceptAllowView(dir, T, bytes(big))).toEqual({ stored: true });
    expect(readAllowViews(dir)[T]?.defaults).toHaveLength(190);
  });

  it('keeps a view per sender and a higher body.version replaces it', () => {
    expect(acceptAllowView(dir, T, bytes(view(2)))).toEqual({ stored: true });
    expect(acceptAllowView(dir, T, bytes(view(3, 'newer')))).toEqual({ stored: true });
    expect(readAllowViews(dir)[T]?.version).toBe(3);
    expect(readAllowViews(dir)[T]?.defaults[0]?.command).toBe('newer');
  });

  it('an equal or older version never replaces the held one', () => {
    acceptAllowView(dir, T, bytes(view(5)));
    expect(acceptAllowView(dir, T, bytes(view(5, 'same-number')))).toEqual({ stored: false });
    expect(acceptAllowView(dir, T, bytes(view(4, 'older')))).toEqual({ stored: false });
    expect(readAllowViews(dir)[T]?.defaults[0]?.command).toBe('tool-exe push x');
  });

  it('refuses a view that is not about its sender, naming both', () => {
    expect(() => acceptAllowView(dir, OTHER, bytes(view(1)))).toThrow(/names machine .* as its target but .* sent it/);
  });

  it('refuses text that is not JSON or not a policy body, with the cause', () => {
    expect(() => acceptAllowView(dir, T, Buffer.from('nope'))).toThrow(/allow-sync.*not a packed JSON view/);
    expect(() => acceptAllowView(dir, T, bytes({ target: T }))).toThrow(/allow-sync.*not a policy/);
  });

  it('a damaged cache file is an error that names the file and the fix, never an empty cache', () => {
    writeFileSync(allowCacheFile(dir), '{ broken');
    expect(() => readAllowViews(dir)).toThrow(/allow-cache\.json.*not valid JSON.*delete it/);
    expect(() => acceptAllowView(dir, T, bytes(view(1)))).toThrow(/allow-cache\.json/);
  });

  it('writes {v, views} atomically to <configDir>/allow-cache.json', () => {
    acceptAllowView(dir, T, bytes(view(1)));
    const file = JSON.parse(readFileSync(allowCacheFile(dir), 'utf8')) as { v: number; views: Record<string, unknown> };
    expect(file.v).toBe(1);
    expect(Object.keys(file.views)).toEqual([T]);
  });
});
