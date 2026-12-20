import { describe, expect, it } from 'vitest';
import { createCategoryReader } from './discoveryCategories.js';

describe('the Windows network category reader', () => {
  const json = '[{"InterfaceAlias":"Ethernet","NetworkCategory":1}]';

  it('is undetectable off Windows and spawns nothing', async () => {
    let spawned = 0;
    const read = createCategoryReader({ platform: 'linux', run: async () => (spawned++, ''), now: () => 0 });
    expect(await read()).toEqual({ kind: 'undetectable' });
    expect(spawned).toBe(0);
  });
  it('parses the PowerShell output into a map by InterfaceAlias', async () => {
    const read = createCategoryReader({ platform: 'win32', run: async () => json, now: () => 0 });
    expect(await read()).toEqual({ kind: 'known', byAlias: new Map([['Ethernet', 1]]) });
  });
  it('asks PowerShell for exactly InterfaceAlias and NetworkCategory, with no profile and no window', async () => {
    let seen: { file: string; args: string[] } | undefined;
    const read = createCategoryReader({ platform: 'win32', run: async (file, args) => ((seen = { file, args }), json), now: () => 0 });
    await read();
    expect(seen?.file).toBe('powershell');
    expect(seen?.args).toContain('-NoProfile');
    expect(seen?.args.join(' ')).toMatch(/Get-NetConnectionProfile.*InterfaceAlias,NetworkCategory.*ConvertTo-Json/);
  });
  it('a failing or unparsable read is "unknown" with the cause (never private, never silent)', async () => {
    const missing = createCategoryReader({ platform: 'win32', run: async () => Promise.reject(new Error('spawn powershell ENOENT')), now: () => 0 });
    expect(await missing()).toEqual({ kind: 'unknown', cause: expect.stringMatching(/powershell ENOENT.*machine discovery enable/s) });
    const bad = createCategoryReader({ platform: 'win32', run: async () => 'not json', now: () => 0 });
    expect(await bad()).toEqual({ kind: 'unknown', cause: expect.stringMatching(/not JSON/) });
  });
  it('caches for 30 s, so the 2 s refresh does not spawn PowerShell every time', async () => {
    let t = 0;
    let spawned = 0;
    const read = createCategoryReader({ platform: 'win32', run: async () => (spawned++, json), now: () => t });
    await read();
    t = 29_000;
    await read();
    expect(spawned).toBe(1);
    t = 31_000;
    await read();
    expect(spawned).toBe(2);
  });
});
