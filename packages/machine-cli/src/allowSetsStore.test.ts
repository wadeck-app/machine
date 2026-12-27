import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowSetDigest, manifestToWire, parseManifest, type AllowSetsData, type StoredAllowSet } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allowSetsFile, createMemoryAllowSets, readAllowSets, transactAllowSets } from './allowSetsStore.js';

// <configDir>/allow-sets.json: the sets other machines asked for (allow-set-request.md). It must survive a restart (a set has no waiting connection), hold no
// secret, be written atomically (0600) and refuse a damaged file loudly with the fix.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-allow-sets-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function aSet(over: Partial<StoredAllowSet> = {}): StoredAllowSet {
  const parsed = parseManifest(JSON.stringify({ v: 1, name: 'task remote', entries: [{ id: 'a', shell: 'sh', text: 'flow status' }] }), 'sh');
  if (!parsed.ok) {
    throw new Error('invalid');
  }
  return { id: '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab', peer: '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab', peerName: 'caller', digest: allowSetDigest(parsed.manifest), name: 'task remote', createdAt: 1_800_000_000, expiresAt: 1_800_086_400, manifest: manifestToWire(parsed.manifest), ...over };
}
const add = (set: StoredAllowSet) => transactAllowSets(dir, (data) => ({ data: { v: 1, sets: [...data.sets, set] }, changed: true, result: undefined }));

describe('allow-sets.json', () => {
  it('no file: no sets, and reading does not create one', () => {
    expect(readAllowSets(dir)).toEqual({ v: 1, sets: [] });
    expect(existsSync(allowSetsFile(dir))).toBe(false);
  });

  it('a stored set is read again (it survives a restart) and the file is 0600 JSON without any key', () => {
    add(aSet());
    expect(readAllowSets(dir).sets).toHaveLength(1);
    const text = readFileSync(allowSetsFile(dir), 'utf8');
    expect(JSON.parse(text).v).toBe(1);
    expect(text).not.toMatch(/passphrase|privateKey|secret/i);
    if (process.platform !== 'win32') {
      expect(statSync(allowSetsFile(dir)).mode & 0o777).toBe(0o600);
    }
  });

  it('writes only when the change says so', () => {
    const result = transactAllowSets(dir, (data) => ({ data, changed: false, result: 'x' }));
    expect(result).toBe('x');
    expect(existsSync(allowSetsFile(dir))).toBe(false);
  });

  it('a damaged file stops the caller with the file name and the fix, and is left as it is', () => {
    writeFileSync(allowSetsFile(dir), '{not json');
    expect(() => readAllowSets(dir)).toThrow(/allow-sets\.json[\s\S]*Delete/);
    expect(() => add(aSet())).toThrow(/allow-sets\.json/);
    expect(readFileSync(allowSetsFile(dir), 'utf8')).toBe('{not json');
  });

  it('a forged set (digest that does not match its manifest) is refused when read', () => {
    writeFileSync(allowSetsFile(dir), `${JSON.stringify({ v: 1, sets: [{ ...aSet(), digest: 'f'.repeat(64) }] })}\n`);
    expect(() => readAllowSets(dir)).toThrow(/digest/);
  });

  it('the in-memory store used by tests has the same contract', () => {
    const mem = createMemoryAllowSets();
    mem.transact((data: AllowSetsData) => ({ data: { v: 1, sets: [aSet()] }, changed: true, result: undefined }));
    expect(mem.read().sets).toHaveLength(1);
  });
});
