import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resultViaDaemon, submitViaDaemon } from './logClient.js';
import { runDistribute } from '../cliDistribute.js';
import type { CommandContext } from '../cliTypes.js';
import type { DistributePort } from '../distributeTypes.js';
import { createOut } from '../out.js';
import { logCommands } from './logWiring.js';
import { makeTestCluster, waitFor } from './logTestCluster.js';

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
        if (c.topic === 'big') {
          throw new Error('too big: fix it');
        }
        return { id: 'p1' };
      },
      result: (id) => ({ state: 'pending', reason: `waiting ${id}` }),
      status: async () => ({ applied: 0, decided: 0 }),
      acknowledge: () => undefined,
    }), () => undefined, 'm1');
    expect(await cmds.logSubmit({ topic: 'demo', args: { a: 1 } })).toEqual({ ok: true, id: 'p1' });
    expect(calls).toEqual([{ topic: 'demo', args: { a: 1 } }]);
    expect(await cmds.logSubmit({ topic: 'big', args: 1 })).toEqual({ ok: false, message: 'too big: fix it' });
    expect(await cmds.logSubmit({})).toMatchObject({ ok: false, message: expect.stringContaining('expected') });
    expect(await cmds.logResult({ id: 'p1' })).toEqual({ ok: true, result: { state: 'pending', reason: 'waiting p1' } });
    expect(await cmds.logResult({})).toMatchObject({ ok: false });
  });

  it('answers that the log is still starting while the service does not exist yet', async () => {
    const cmds = logCommands(() => undefined, () => undefined, 'm1');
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

describe('local commands logStatus and logAcknowledge (MACH-283)', () => {
  const marker = { index: 3, cause: 'disk full', fix: 'repair it' };
  const service = (state: { marker?: typeof marker }) => ({
    submit: async () => ({ id: 'p' }),
    result: () => ({ state: 'done' as const }),
    status: async () => ({ applied: 5, decided: 7, ...(state.marker !== undefined ? { divergentSince: state.marker } : {}) }),
    acknowledge: () => {
      const m = state.marker;
      delete state.marker;
      return m;
    },
  });

  it('logStatus answers the status of the service', async () => {
    const cmds = logCommands(() => service({ marker }), () => undefined, 'm1');
    expect(await cmds.logStatus()).toEqual({ ok: true, status: { applied: 5, decided: 7, divergentSince: marker } });
  });

  it('logAcknowledge writes ONE audit line, then clears the marker; nothing is audited when there is none', async () => {
    const audit: Record<string, unknown>[] = [];
    const state: { marker?: typeof marker } = { marker };
    const cmds = logCommands(() => service(state), (r) => void audit.push(r), 'm1');
    expect(await cmds.logAcknowledge()).toEqual({ ok: true, cleared: marker });
    expect(audit).toEqual([expect.objectContaining({ event: 'divergent-acknowledged', index: 3, cause: 'disk full', actor: 'm1' })]);
    expect(await cmds.logAcknowledge()).toEqual({ ok: true });
    expect(audit).toHaveLength(1);
  });

  it('keeps the marker when the audit line cannot be written', async () => {
    const state: { marker?: typeof marker } = { marker };
    const cmds = logCommands(() => service(state), () => {
      throw new Error('audit log closed');
    }, 'm1');
    expect(await cmds.logAcknowledge()).toMatchObject({ ok: false, message: expect.stringContaining('audit log closed') });
    expect(state.marker).toEqual(marker);
  });
});

describe('divergent commands through the REGISTERED daemon commands over a real service (MACH-320)', () => {
  // the CLI side of logClient.ts: the answers of the daemon commands become the DistributePort
  const portOver = (cmds: ReturnType<typeof logCommands>): DistributePort => ({
    daemonRunning: () => true, blobStatus: async () => { throw new Error('no attachment is sent here'); },
    submit: async () => ({ ok: false, code: 'starting', message: 'unused', fix: 'unused' }),
    result: async () => ({ state: 'done' }),
    watch: async () => ({ ok: false, code: 'starting', message: 'unused', fix: 'unused' }),
    release: async () => undefined,
    after: () => () => undefined,
    precheck: () => ({ refused: [], unknown: [] }),
    status: async () => {
      const a = await cmds.logStatus();
      if (!a.ok) {
        throw new Error(a.message);
      }
      return a.status;
    },
    acknowledge: async () => {
      const a = await cmds.logAcknowledge();
      if (!a.ok) {
        throw new Error(a.message);
      }
      return a.cleared;
    },
    actors: async () => [],
  });
  const run = async (cmds: ReturnType<typeof logCommands>, acknowledge: boolean) => {
    let out = '';
    let err = '';
    const o = createOut({ stdout: (t) => void (out += t), stderr: (t) => void (err += t), detail: () => undefined, logPath: undefined, verbose: false, json: false });
    const ctx = { args: { json: false, passthrough: [], ...(acknowledge ? { acknowledge: true } : {}) }, rest: ['status'], io: {}, configDir: dir, env: {}, out: o } as unknown as CommandContext;
    return { code: await runDistribute(ctx, portOver(cmds)), out, err };
  };

  it('status shows the marker, --acknowledge audits it with the actor then clears it, status is clean again', async () => {
    const c = makeTestCluster(3, { extraAppliers: (id) => ({ boom: { apply: () => { if (id === 'm2') {
      throw new Error('disk full');
    } } } }) });
    const { id } = await c.m('m1').node.submit({ topic: 'boom', args: {} });
    await waitFor(() => c.m('m2').node.result(id).index !== undefined, 'boom ended on m2');
    const audit: Record<string, unknown>[] = [];
    const cmds = logCommands(() => c.m('m2').node, (r) => void audit.push(r), 'm2');

    const before = await run(cmds, false);
    expect(before.out).toContain('divergent since entry 1');
    expect(before.err).toContain('disk full');

    const cleared = await run(cmds, true);
    expect(cleared.out).toContain('cleared and audited');
    expect(audit).toEqual([expect.objectContaining({ event: 'divergent-acknowledged', index: 1, actor: 'm2' })]);

    expect((await run(cmds, false)).out).toContain('not divergent');
    expect((await run(cmds, true)).out).toContain('not divergent: nothing to clear');
    expect(audit).toHaveLength(1);
  });
});
