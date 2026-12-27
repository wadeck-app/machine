import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseManifest, recordSentSet } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSentSets, sentSetsFile, transactSentSets } from './sentSetsStore.js';

// <configDir>/sent-sets.json: what THIS machine asked other machines for (MACH-250), kept before any read of the peer. Same conventions as allow-sets.json.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-sent-sets-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const manifest = () => {
  const parsed = parseManifest(JSON.stringify({ v: 1, name: 'task remote', entries: [{ id: 'a', shell: 'sh', text: 'flow status' }] }), 'sh');
  if (!parsed.ok) {
    throw new Error('invalid');
  }
  return parsed.manifest;
};
const add = () => transactSentSets(dir, (data) => ({ data: recordSentSet(data, { requestId: '5a4e28ba-2fa1-4d3b-a3f4-0123456789ab', target: { uuid: '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab', name: 'thinkcentre' }, manifest: manifest(), ttl: 86_400, now: Math.floor(Date.now() / 1000) }), changed: true, result: undefined }));

describe('sent-sets.json', () => {
  it('no file: nothing sent, and reading does not create one', () => {
    expect(readSentSets(dir)).toEqual({ v: 1, sent: [] });
    expect(existsSync(sentSetsFile(dir))).toBe(false);
  });

  it('a record survives a restart, the file is 0600 JSON without any key', () => {
    add();
    expect(readSentSets(dir).sent).toHaveLength(1);
    const text = readFileSync(sentSetsFile(dir), 'utf8');
    expect(text).not.toMatch(/passphrase|privateKey|secret/i);
    if (process.platform !== 'win32') {
      expect(statSync(sentSetsFile(dir)).mode & 0o777).toBe(0o600);
    }
  });

  it('writes only when the change says so', () => {
    expect(transactSentSets(dir, (data) => ({ data, changed: false, result: 'x' }))).toBe('x');
    expect(existsSync(sentSetsFile(dir))).toBe(false);
  });

  it('a damaged file stops the caller with the file name and the fix, and is left as it is', () => {
    writeFileSync(sentSetsFile(dir), '{not json');
    expect(() => readSentSets(dir)).toThrow(/sent-sets\.json[\s\S]*Delete/);
    expect(() => add()).toThrow(/sent-sets\.json/);
    expect(readFileSync(sentSetsFile(dir), 'utf8')).toBe('{not json');
  });
});
