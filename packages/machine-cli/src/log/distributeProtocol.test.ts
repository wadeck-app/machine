import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createTestDaemon } from '@wadeck-app/singleton-daemon-kit';
import { describe, expect, it } from 'vitest';
import { runDistribute } from '../cliDistribute.js';
import type { CommandContext } from '../cliTypes.js';
import { daemonDistributePort } from '../distributeClientPort.js';
import { distributeSettingsFile } from '../distributeSettings.js';
import { createOut } from '../out.js';
import { distributeCommands } from './distributeCommands.js';
import { checkProtocol, DISTRIBUTE_ACCEPTS, DISTRIBUTE_ERROR_CODES, DISTRIBUTE_FINAL_ERROR_CODES, DISTRIBUTE_PHASES, DISTRIBUTE_PROTOCOL } from './distributeProtocol.js';
import { makeTestCluster } from './logTestCluster.js';
import { logCommands } from './logWiring.js';

interface ContractFile {
  [key: string]: unknown;
  errorCodes: string[];
  phases: string[];
  finalErrorCodes: string[];
  commands: string[];
}
const contract: ContractFile = JSON.parse(readFileSync(resolve(__dirname, '../../../machine-distribute-client/contract/distribute-protocol-1.json'), 'utf8'));

describe('contract file', () => {
  it('pins the version, the range, the codes and the phases to the code', () => {
    expect(contract['protocol']).toBe(DISTRIBUTE_PROTOCOL);
    expect(contract['accepts']).toBe(DISTRIBUTE_ACCEPTS);
    expect(contract.errorCodes).toEqual([...DISTRIBUTE_ERROR_CODES]);
    expect(contract.phases).toEqual([...DISTRIBUTE_PHASES]);
    expect(contract.finalErrorCodes).toEqual([...DISTRIBUTE_FINAL_ERROR_CODES]);
  });

  it('serves 1.x only, and 1.0.0 is served', () => {
    expect(checkProtocol('1.0.0')).toEqual({ ok: true });
    expect(checkProtocol('1.7.2')).toEqual({ ok: true });
  });
});

describe('the held request', () => {
  it('over the REAL daemon HTTP server: held until the state changes, with the client timeout disabled', async () => {
    const c = makeTestCluster(3, { reports: true, settings: { maxAttempts: 100 } });
    c.sleep('m2');
    c.sleep('m3');
    const cmds = distributeCommands({ service: () => c.m('m1').node, awaits: () => c.m('m1').awaits, settings: () => c.settings, precheck: () => ({ refused: [], unknown: [] }) });
    await using daemon = await createTestDaemon({ commands: cmds });
    const sub = (await daemon.client.send('distributeSubmit', { protocol: DISTRIBUTE_PROTOCOL, text: '<@demo> go' })) as { ok: true; id: string };
    expect(sub.ok).toBe(true);
    const first = (await daemon.client.send('distributeWatch', { protocol: DISTRIBUTE_PROTOCOL, id: sub.id, revision: 0 })) as { revision: number };
    let answered = false;
    const held = daemon.client.send('distributeWatch', { protocol: DISTRIBUTE_PROTOCOL, id: sub.id, revision: first.revision }, { timeoutMs: 0 }).then((a) => {
      answered = true;
      return a;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(answered).toBe(false);
    c.m('m1').awaits.fail(sub.id, { cause: 'stopped by the test', fix: 'none' });
    expect(await held).toMatchObject({ ok: true, revision: first.revision + 1, final: true });
  });
});

describe('machine distribute over the REAL daemon HTTP server', () => {
  it('after waitSeconds the CLI releases its held watch and prints pending', async () => {
    const c = makeTestCluster(3, { reports: true, settings: { maxAttempts: 100 } });
    c.sleep('m2');
    c.sleep('m3');
    const distribute = distributeCommands({ service: () => c.m('m1').node, awaits: () => c.m('m1').awaits, settings: () => c.settings, precheck: () => ({ refused: [], unknown: [] }) });
    let released = 0;
    const commands = {
      ...distribute,
      distributeRelease: (p: unknown) => {
        released++;
        return distribute.distributeRelease(p);
      },
      ...logCommands(() => c.m('m1').node, () => undefined, 'm1'),
    };
    await using daemon = await createTestDaemon({ commands });
    const dir = mkdtempSync(join(tmpdir(), 'machine-cli-watch-'));
    try {
      writeFileSync(distributeSettingsFile(dir), JSON.stringify({ v: 1, waitSeconds: 1 }));
      let out = '';
      let err = '';
      const o = createOut({ stdout: (t) => void (out += t), stderr: (t) => void (err += t), detail: () => undefined, logPath: undefined, verbose: false, json: false });
      const ctx = { args: { json: false, passthrough: ['<@demo>', 'go'] }, rest: [], io: {}, configDir: dir, env: {}, out: o } as unknown as CommandContext;
      // the port talks to the config dir of the test daemon, the settings are read from ours
      const at = () => daemon.configDir;
      const port = {
        ...daemonDistributePort,
        daemonRunning: () => true,
        precheck: () => ({ refused: [], unknown: [] }),
        submit: (_d: string, cmd: { text: string }) => daemonDistributePort.submit(at(), cmd),
        result: (_d: string, id: string) => daemonDistributePort.result(at(), id),
        watch: (_d: string, id: string, revision: number, watcher: string) => daemonDistributePort.watch(at(), id, revision, watcher),
        release: (_d: string, watcher: string) => daemonDistributePort.release(at(), watcher),
      };
      expect(await runDistribute(ctx, port), err).toBe(0);
      expect(out).toContain('queued as');
      expect(released).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
