import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoveredFile, discoveryFile, readDiscovered, readDiscoveryMode, writeDiscovered, writeDiscoveryMode } from './discoveryStore.js';

const dirs: string[] = [];
const dir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'disco-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const BOB = '22222222-2222-4222-8222-222222222222';

describe('discovery.json (the mode)', () => {
  it('an absent file is auto', () => expect(readDiscoveryMode(dir())).toBe('auto'));
  it('round-trips on and off', () => {
    const d = dir();
    writeDiscoveryMode(d, 'on');
    expect(readDiscoveryMode(d)).toBe('on');
    writeDiscoveryMode(d, 'off');
    expect(readDiscoveryMode(d)).toBe('off');
  });
  it('a damaged file is a LOUD error naming the path and the fix, never "off" or "auto"', () => {
    const d = dir();
    writeFileSync(discoveryFile(d), '{nope');
    expect(() => readDiscoveryMode(d)).toThrow(/discovery\.json.*not valid JSON.*machine discovery (enable|disable)/s);
    writeFileSync(discoveryFile(d), JSON.stringify({ v: 1, mode: 'sometimes' }));
    expect(() => readDiscoveryMode(d)).toThrow(/mode.*auto, on or off/s);
    writeFileSync(discoveryFile(d), JSON.stringify({ v: 2, mode: 'on' }));
    expect(() => readDiscoveryMode(d)).toThrow(/version/);
  });
});

describe('discovered.json (address hints)', () => {
  const NOW = 1_700_000_000_000;
  it('round-trips hints and drops those older than 10 minutes', () => {
    const d = dir();
    writeDiscovered(d, [{ uuid: BOB, host: '192.168.1.30', port: 47921, seenAt: NOW - 1000 }, { uuid: BOB, host: '192.168.1.31', port: 47921, seenAt: NOW - 11 * 60_000 }]);
    expect(readDiscovered(d, NOW).hints).toEqual([{ uuid: BOB, host: '192.168.1.30', port: 47921, seenAt: NOW - 1000 }]);
  });
  it('re-applies the destination rules when READING (a hand-edited file cannot send a call to loopback or link-local)', () => {
    const d = dir();
    writeFileSync(discoveredFile(d), JSON.stringify({ v: 1, hints: [{ uuid: BOB, host: '127.0.0.1', port: 47921, seenAt: NOW }, { uuid: BOB, host: '169.254.1.1', port: 1, seenAt: NOW }, { uuid: BOB, host: '192.168.1.30', port: 47921, seenAt: NOW }] }));
    const read = readDiscovered(d, NOW);
    expect(read.hints.map((h) => h.host)).toEqual(['192.168.1.30']);
    expect(read.problems.join('\n')).toMatch(/127\.0\.0\.1.*loopback/);
  });
  it('a missing file is empty; a damaged one is empty WITH a problem naming the path and the fix (a cache never stops a run)', () => {
    const d = dir();
    expect(readDiscovered(d, NOW)).toEqual({ hints: [], problems: [] });
    writeFileSync(discoveredFile(d), 'garbage');
    const read = readDiscovered(d, NOW);
    expect(read.hints).toEqual([]);
    expect(read.problems.join('\n')).toMatch(/discovered\.json.*delete it/);
  });
  it('keeps at most 4 hints per peer', () => {
    const d = dir();
    writeDiscovered(d, Array.from({ length: 7 }, (_, i) => ({ uuid: BOB, host: `192.168.1.${i + 10}`, port: 47921, seenAt: NOW - i })));
    expect(readDiscovered(d, NOW).hints).toHaveLength(4);
  });
});
