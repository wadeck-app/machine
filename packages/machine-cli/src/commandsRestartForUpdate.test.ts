import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeCommands } from './commands.js';

// The daemon commands the post-update of an AUTOMATIC update uses: `updateActivity` (what a restart would cut) and `restartForUpdate` (restart now, or defer).

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-restart-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('daemon commands updateActivity and restartForUpdate', () => {
  it('updateActivity answers the held requests and the running commands', () => {
    const commands = makeCommands(dir, 'test', undefined, undefined, undefined, { restart: { activity: () => ({ holds: 2, running: 1 }), request: () => ({ action: 'restart' }) } });
    expect(commands.updateActivity()).toEqual({ holds: 2, running: 1 });
  });

  it('restartForUpdate hands the version to the gate and answers what it decided', () => {
    const asked: string[] = [];
    const commands = makeCommands(dir, 'test', undefined, undefined, undefined, {
      restart: {
        activity: () => ({ holds: 1, running: 0 }),
        request: (v) => {
          asked.push(v);
          return { action: 'deferred', holds: 1, running: 0, capMinutes: 70 };
        },
      },
    });
    expect(commands.restartForUpdate({ version: '2026.11.29-1-aaaaaaaa' })).toEqual({ action: 'deferred', holds: 1, running: 0, capMinutes: 70 });
    expect(asked).toEqual(['2026.11.29-1-aaaaaaaa']);
  });

  it('restartForUpdate without a version is refused with the expected shape', () => {
    const commands = makeCommands(dir, 'test', undefined, undefined, undefined, { restart: { activity: () => ({ holds: 0, running: 0 }), request: () => ({ action: 'restart' }) } });
    expect(() => commands.restartForUpdate({})).toThrow(/missing "version"/);
  });

  it('without a daemon behind it, both say so instead of answering zero', () => {
    const commands = makeCommands(dir, 'test');
    expect(() => commands.updateActivity()).toThrow(/daemon/);
    expect(() => commands.restartForUpdate({ version: 'V' })).toThrow(/daemon/);
  });
});
