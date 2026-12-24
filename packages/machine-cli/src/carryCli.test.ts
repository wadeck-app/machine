import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordOriginCopy } from './carryOrigin.js';
import { carrySettingsFile, readCarrySettings, effectiveCarrySettings } from './carrySettings.js';
import { makeStoreFixture } from './policyStoreFixture.js';
import { cli } from './testing.js';

// carriers.md D-C10 and Q1 (decided by the user): ON by default on every trusted peer; a LOCAL off switch (`carry-hold`) and `carry-exclude <machine>` at the
// origin. Both are visible in `machine status`.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-carry-cli-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('carry settings file', () => {
  it('absent: holds by default, nobody excluded', () => {
    expect(readCarrySettings(dir)).toEqual({ hold: true, exclude: [], present: false });
  });

  it('a damaged file is an error naming the file and the fix, never a silent default', () => {
    writeFileSync(carrySettingsFile(dir), '{ nope');
    expect(() => readCarrySettings(dir)).toThrow(/carry-settings\.json.*machine carry --reset/s);
  });

  it('effective settings fail closed on a damaged file: no holding, no document handed to any third machine', () => {
    writeFileSync(carrySettingsFile(dir), '{ nope');
    const e = effectiveCarrySettings(dir);
    expect(e.hold).toBe(false);
    expect(e.excludeAll).toBe(true);
    expect(e.problem).toMatch(/machine carry --reset/);
  });

  it('rejects an unknown field or a bad uuid', () => {
    writeFileSync(carrySettingsFile(dir), JSON.stringify({ v: 1, hold: true, exclude: ['x'] }));
    expect(() => readCarrySettings(dir)).toThrow(/exclude/);
    writeFileSync(carrySettingsFile(dir), JSON.stringify({ v: 1, hold: true, exclude: [], extra: 1 }));
    expect(() => readCarrySettings(dir)).toThrow(/extra/);
  });
});

describe('machine carry', () => {
  it('shows the defaults and how to change them', async () => {
    const r = await cli(dir, ['carry']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/holds documents for other machines: on \(default\)/);
    expect(r.out).toMatch(/machine carry off/);
    expect(r.out).toMatch(/machine carry exclude <machine>/);
  });

  it('off and on are saved, the off switch is local and says what it keeps', async () => {
    const off = await cli(dir, ['carry', 'off']);
    expect(off.code, off.err).toBe(0);
    expect(JSON.parse(readFileSync(carrySettingsFile(dir), 'utf8'))).toMatchObject({ v: 1, hold: false });
    expect(off.out).toMatch(/still receives its own/);
    expect((await cli(dir, ['carry'])).out).toMatch(/off \(setting\)/);
    await cli(dir, ['carry', 'on']);
    expect(readCarrySettings(dir).hold).toBe(true);
  });

  it('--json is one document', async () => {
    const j = JSON.parse((await cli(dir, ['carry', '--json'])).out) as { hold: boolean; exclude: string[]; file: string };
    expect(j).toMatchObject({ hold: true, exclude: [], file: carrySettingsFile(dir) });
  });

  it('an unknown word is a usage error with the fix', async () => {
    const r = await cli(dir, ['carry', 'maybe']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/machine carry \[on\|off\|exclude <machine>\|include <machine>\|--reset\]/);
  });

  it('exclude needs a machine and refuses one that is not a trusted peer, naming the cause', async () => {
    const missing = await cli(dir, ['carry', 'exclude']);
    expect(missing.code).not.toBe(0);
    const fx = makeStoreFixture('machine-carry-cli-');
    try {
      const r = await cli(fx.dir, ['carry', 'exclude', 'nobody']);
      expect(r.code).not.toBe(0);
      expect(r.err).toMatch(/nobody/);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('--reset deletes the setting', async () => {
    await cli(dir, ['carry', 'off']);
    const r = await cli(dir, ['carry', '--reset']);
    expect(r.code, r.err).toBe(0);
    expect(readCarrySettings(dir).present).toBe(false);
  });

  it('machine status shows the switch, the exclusions and the command', async () => {
    const fx = makeStoreFixture('machine-carry-cli-');
    try {
      const r = await cli(fx.dir, ['status', '--verbose']);
      expect(r.out + r.err).toMatch(/carry: this machine holds documents for other machines \(on, default\)/);
      await cli(fx.dir, ['carry', 'off']);
      const off = await cli(fx.dir, ['status', '--json']);
      expect(JSON.parse(off.out)).toMatchObject({ carry: { hold: false, exclude: [] } });
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('machine status lists the documents signed here that no machine acknowledged (held by = a claim) and says so in the JSON', async () => {
    const fx = makeStoreFixture('machine-carry-cli-');
    try {
      const at = Math.floor(Date.now() / 1000);
      const document = { body: { v: 2, kind: 'policy', to: '22222222-2222-4222-8222-222222222222', id: 'doc-1', issuedAt: at, expiresAt: at + 86_400 }, signature: 'x' } as never;
      recordOriginCopy(fx.dir, { document, toName: 'mac-m2', holders: [{ uuid: '33333333-3333-4333-8333-333333333333', name: 'thinkcentre', at }] }, at);
      const r = await cli(fx.dir, ['status', '--verbose']);
      expect(r.out + r.err).toContain('carry: for mac-m2: policy held by thinkcentre (reported by them), not applied yet');
      const json = JSON.parse((await cli(fx.dir, ['status', '--json'])).out);
      expect(json.documentsSigned).toEqual([expect.objectContaining({ machine: 'mac-m2', kind: 'policy', state: 'held', heldBy: ['thinkcentre'] })]);
      // Nothing signed here: no key at all.
      const none = makeStoreFixture('machine-carry-cli-');
      try {
        expect(JSON.parse((await cli(none.dir, ['status', '--json'])).out)).not.toHaveProperty('documentsSigned');
      } finally {
        rmSync(none.dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });
});
