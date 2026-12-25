import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resultViaDaemon, submitViaDaemon } from './logClient.js';
import { logCommands } from './logWiring.js';

const base = resolve(__dirname, '../../../../.claude/tmp/log-daemon');
let dir: string;
beforeEach(() => {
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, 'wiring-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('local commands of the daemon for the CLI', () => {
  it('logSubmit and logResult pass to the service and report expected failures as answers', async () => {
    const calls: unknown[] = [];
    const cmds = logCommands(() => ({
      submit: async (c) => {
        calls.push(c);
        if (c.topic === 'big') throw new Error('too big: fix it');
        return { id: 'p1' };
      },
      result: (id) => ({ state: 'pending', reason: `waiting ${id}` }),
    }));
    expect(await cmds.logSubmit({ topic: 'demo', args: { a: 1 } })).toEqual({ ok: true, id: 'p1' });
    expect(calls).toEqual([{ topic: 'demo', args: { a: 1 } }]);
    expect(await cmds.logSubmit({ topic: 'big', args: 1 })).toEqual({ ok: false, message: 'too big: fix it' });
    expect(await cmds.logSubmit({})).toMatchObject({ ok: false, message: expect.stringContaining('expected') });
    expect(await cmds.logResult({ id: 'p1' })).toEqual({ ok: true, result: { state: 'pending', reason: 'waiting p1' } });
    expect(await cmds.logResult({})).toMatchObject({ ok: false });
  });

  it('answers that the log is still starting while the service does not exist yet', async () => {
    const cmds = logCommands(() => undefined);
    expect(await cmds.logSubmit({ topic: 'demo' })).toMatchObject({ ok: false, message: expect.stringContaining('still starting') });
    expect(await cmds.logResult({ id: 'x' })).toMatchObject({ ok: false });
  });
});

describe('CLI client', () => {
  it('without a running daemon fails loudly with the fix (no in-process log)', async () => {
    await expect(submitViaDaemon(dir, { topic: 'demo', args: {} })).rejects.toThrow(/daemon of this machine is not running.*machine startup enable/);
    await expect(resultViaDaemon(dir, 'x')).rejects.toThrow(/not running/);
  });
});
