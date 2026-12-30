import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeAppMessageDeps } from './appMessageDeps.js';
import { AppMessageHandlers } from './appMessageHandlers.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-appdeps-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('makeAppMessageDeps', () => {
  it('takes the handled-id limit from app-message-settings.json, also when it changes while running', async () => {
    const { dedupe } = makeAppMessageDeps({ configDir: dir, now: () => 1000, adminPublicKey: () => '', directory: { find: () => undefined }, handlers: new AppMessageHandlers() });
    const settings = (max: number) => writeFileSync(join(dir, 'app-message-settings.json'), JSON.stringify({ v: 1, maxHandledMessageIds: max }));
    settings(1);
    await dedupe.consume('a', 2000, () => undefined);
    await expect(dedupe.consume('b', 2000, () => undefined)).rejects.toThrow(/limit 1.*maxHandledMessageIds/s);
    settings(2);
    expect((await dedupe.consume('b', 2000, () => undefined)).outcome).toBe('handled');
  });
});
