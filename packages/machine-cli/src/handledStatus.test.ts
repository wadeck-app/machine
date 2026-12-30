import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli, ok } from './testing.js';

// `machine status` and the handled-id register (app-message-handled.json): full or unusable is a warning line and a JSON field, never a status failure.

let dir: string;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'machine-handled-'));
  await ok(dir, ['init', '--name', 'desktop']);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const register = (keepUntil: number): void => writeFileSync(join(dir, 'app-message-handled.json'), JSON.stringify({ v: 1, entries: { a: { state: 'done', keepUntil } } }));
const limit = (max: number): void => writeFileSync(join(dir, 'app-message-settings.json'), JSON.stringify({ v: 1, maxHandledMessageIds: max }));
const json = async (): Promise<{ handledRegister?: unknown }> => JSON.parse((await cli(dir, ['status', '--json'])).out);
const later = (): number => Math.floor(Date.now() / 1000) + 3600;

describe('machine status: the handled-id register', () => {
  it('a full register is a warning that names the setting, and a JSON field', async () => {
    register(later());
    limit(1);
    const r = await cli(dir, ['status']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/\[warn\].*app-message-handled\.json is full \(1 live ids, limit 1\).*maxHandledMessageIds.*app-message-settings\.json/);
    expect(await json()).toMatchObject({ handledRegister: { full: true, live: 1, limit: 1 } });
  });

  it('expired ids and room left say nothing', async () => {
    register(1);
    limit(1);
    expect((await cli(dir, ['status'])).out).not.toContain('app-message-handled.json');
    expect(await json()).not.toHaveProperty('handledRegister');
  });

  it('a corrupt register is a warning, status still succeeds', async () => {
    writeFileSync(join(dir, 'app-message-handled.json'), '{not json');
    const r = await cli(dir, ['status']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/\[warn\].*app-message-handled\.json.*Fix:/);
    expect(await json()).toMatchObject({ handledRegister: { error: expect.stringContaining('app-message-handled.json') } });
  });
});
