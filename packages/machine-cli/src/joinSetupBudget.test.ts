import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { cli, cliRaw, fakeTiming } from './testing.js';

// The first commands people run, with their line budgets (user targets 2026-12-21: join/setup 15-20 lines, MACH-112/113/114). The relay is the in-process fake of the other
// tests (a loopback HTTP server, no daemon); every other dependency is injected.

const lineCount = (text: string): number => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length);
const forbidden = (what: string) => async (): Promise<string> => {
  throw new Error(`${what} must not be asked`);
};

let root: string;
let a: string;
let b: string;
let relay: FakeRelay;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-budget-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  relay = await startFakeRelay({ code: '12345678', moreCodes: ['22223333'], adminCode: '87654321' });
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});
const consoleApprovesAll = (): void => {
  for (;;) {
    try {
      relay.deviceApprove();
    } catch {
      return;
    }
  }
};

describe('machine setup (first machine, --policy given): 20 lines at most, no step header, no separator', () => {
  it('stdout and stderr together', async () => {
    const r = await cli(a, ['setup', relay.url, '--generate'], forbidden('a hidden prompt'), { timing: fakeTiming(consoleApprovesAll), ask: forbidden('a question'), hostname: () => 'desktop' });
    expect(r.code, r.err).toBe(0);
    expect(lineCount(r.out) + lineCount(r.err), r.out + r.err).toBeLessThanOrEqual(20);
    expect(r.out + r.err).not.toMatch(/={10}|Step \d/);
    expect(r.out).toMatch(/^\[ok\] identity created: "desktop"\n/);
    expect(r.out).toContain('\n[ok] enrolled "desktop": first machine of the network; allow list managed by the network\n');
    expect(r.out).toContain('    machine startup enable');
    expect(r.err).toMatch(/Admin passphrase \(shown once, write it down: it cannot be recovered\):\n {2}[A-Z0-9-]{20,}\n/);
  });
});

describe('machine join', () => {
  it('on a machine that already joined a relay (MACH-112): two lines and the log, nothing printed before it, no separator', async () => {
    const first = await cli(a, ['setup', relay.url, '--generate'], forbidden('a hidden prompt'), { timing: fakeTiming(consoleApprovesAll), ask: forbidden('a question'), hostname: () => 'desktop' });
    expect(first.code, first.err).toBe(0);
    const again = await cli(a, ['join', relay.url], forbidden('a prompt'), { timing: fakeTiming(consoleApprovesAll), ask: forbidden('a question') });
    expect(again.code).toBe(1);
    expect(again.out).toBe('');
    expect(again.err).toMatch(/^\[fail\] this machine already joined the network of http:\/\/127\.0\.0\.1:\d+\nFix: `machine status` shows its state; `machine join --force` joins again and replaces the saved relay token\nDetails: .*join\.log\n$/);
    expect(lineCount(again.err)).toBe(3);
  });

  it('with no machine found on the LAN (MACH-113): one cause line and the one command', async () => {
    const r = await cliRaw(b, ['join'], forbidden('a prompt'), { ask: forbidden('a question'), discoveryScan: async () => ({ candidates: [], omitted: 0 }) });
    expect(r.code).toBe(1);
    expect(r.out).toBe('Looking for machines on this LAN (about 3 s)...\n');
    expect(r.err).toMatch(/^\[fail\] no machine answered on this LAN \(3 s\)\nFix: run `machine admin invite` on the other machine, then `machine join` here again \(or `machine join --via <host:port>`\)\nDetails: .*join\.log\n$/);
    expect(lineCount(r.err)).toBe(3);
  });
});
