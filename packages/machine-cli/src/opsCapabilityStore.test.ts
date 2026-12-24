import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { noteOpsLevel, opsCapabilityFile, opsCapabilityOf, readOpsCapability } from './opsCapabilityStore.js';

// The capability record of THIS machine about its targets (policy-deltas-candidate.md section 7): positive knowledge, never inferred, never silent when damaged.

const T = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ops-capability-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('opsCapabilityOf', () => {
  it('nothing recorded: not capable, with the way to learn it; the file is not created by a question', () => {
    const q = opsCapabilityOf(dir, T, 'mac-m2');
    expect(q).toMatchObject({ capable: false, known: false });
    expect(q.message).toMatch(/machine admin policy refresh mac-m2/);
    expect(() => readFileSync(opsCapabilityFile(dir), 'utf8')).toThrow(/ENOENT/);
  });
  it('after an answer with level 1: capable, and it survives a restart (the file)', () => {
    noteOpsLevel(dir, { target: T, level: 1, source: 'op-status', now: 100 });
    expect(JSON.parse(readFileSync(opsCapabilityFile(dir), 'utf8'))).toEqual({ v: 1, targets: { [T]: { level: 1, source: 'op-status', at: 100 } } });
    expect(opsCapabilityOf(dir, T, 'mac-m2')).toMatchObject({ capable: true, level: 1, source: 'op-status' });
  });
  it('a later answer of level 0 (a downgrade or no hard links) replaces it', () => {
    noteOpsLevel(dir, { target: T, level: 1, source: 'op-status', now: 100 });
    noteOpsLevel(dir, { target: T, level: 0, source: 'policy-read', now: 200 });
    expect(opsCapabilityOf(dir, T, 'mac-m2')).toMatchObject({ capable: false, known: true, level: 0 });
  });
});

describe('a damaged record is loud, never read as "nobody is capable"', () => {
  it.each([
    ['not JSON', '{ nope'],
    ['an unknown field', JSON.stringify({ v: 1, targets: {}, extra: 1 })],
    ['a wrong version', JSON.stringify({ v: 9, targets: {} })],
  ])('%s: the question and the note both throw, naming the file and the fix, and the file is left alone', (_n, content) => {
    writeFileSync(opsCapabilityFile(dir), content);
    for (const act of [() => opsCapabilityOf(dir, T, 'm'), () => noteOpsLevel(dir, { target: T, level: 1, source: 'op-status', now: 1 }), () => readOpsCapability(dir)]) {
      expect(act).toThrow(/ops-capability\.json.*not a valid.*move it aside.*machine admin policy refresh/s);
    }
    expect(readFileSync(opsCapabilityFile(dir), 'utf8')).toBe(content);
  });
});
