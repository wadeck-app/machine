import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTestDaemon } from '@wadeck-app/singleton-daemon-kit';
import { describe, expect, it } from 'vitest';
import { distributeCommands } from './distributeCommands.js';
import { assertClientTimeoutFits, checkProtocol, DISTRIBUTE_ACCEPTS, DISTRIBUTE_ERROR_CODES, DISTRIBUTE_FINAL_ERROR_CODES, DISTRIBUTE_PHASES, DISTRIBUTE_PROTOCOL } from './distributeProtocol.js';
import { DEFAULT_LOG_SETTINGS } from './logSettings.js';
import { makeTestCluster } from './logTestCluster.js';

const contract = JSON.parse(readFileSync(resolve(__dirname, '../../../machine-distribute-client/contract/distribute-protocol-1.json'), 'utf8')) as Record<string, unknown> & { setting: { default: number }; errorCodes: string[]; phases: string[]; finalErrorCodes: string[]; commands: string[] };

describe('contract file', () => {
  it('pins the version, the range, the codes, the phases and the default hold to the code', () => {
    expect(contract['protocol']).toBe(DISTRIBUTE_PROTOCOL);
    expect(contract['accepts']).toBe(DISTRIBUTE_ACCEPTS);
    expect(contract.errorCodes).toEqual([...DISTRIBUTE_ERROR_CODES]);
    expect(contract.phases).toEqual([...DISTRIBUTE_PHASES]);
    expect(contract.finalErrorCodes).toEqual([...DISTRIBUTE_FINAL_ERROR_CODES]);
    expect(contract.setting.default).toBe(DEFAULT_LOG_SETTINGS.watchHoldSeconds);
    expect(DEFAULT_LOG_SETTINGS.watchHoldSeconds).toBe(25);
  });

  it('serves 1.x only, and 1.0.0 is served', () => {
    expect(checkProtocol('1.0.0')).toEqual({ ok: true });
    expect(checkProtocol('1.7.2')).toEqual({ ok: true });
  });
});

describe('the held request and the timeouts', () => {
  it('a client timeout not longer than the hold fails loudly with the fix', () => {
    expect(() => assertClientTimeoutFits(5000, 25_000)).toThrow(/not longer than the daemon hold \(25000 ms.*Pass \{ timeoutMs \}/);
    expect(() => assertClientTimeoutFits(25_000, 25_000)).toThrow(/not longer/);
    expect(() => assertClientTimeoutFits(26_000, 25_000)).not.toThrow();
  });

  it('over the REAL daemon HTTP server: the hold is not cut by the server, and a client timeout below the hold gives up first', async () => {
    const c = makeTestCluster(3, { reports: true, settings: { watchHoldSeconds: 1, maxAttempts: 100 } });
    c.sleep('m2');
    c.sleep('m3');
    const cmds = distributeCommands({ service: () => c.m('m1').node, awaits: () => c.m('m1').awaits, settings: () => c.settings, precheck: () => ({ refused: [], unknown: [] }) });
    await using daemon = await createTestDaemon({ commands: cmds });
    const sub = (await daemon.client.send('distributeSubmit', { protocol: DISTRIBUTE_PROTOCOL, text: '<@demo> go' })) as { ok: true; id: string; daemon: { watchHoldMs: number } };
    expect(sub.ok).toBe(true);
    expect(sub.daemon.watchHoldMs).toBe(1000);
    assertClientTimeoutFits(4000, sub.daemon.watchHoldMs);
    const first = (await daemon.client.send('distributeWatch', { protocol: DISTRIBUTE_PROTOCOL, id: sub.id, revision: 0 }, { timeoutMs: 4000 })) as { revision: number };
    const t0 = Date.now();
    const held = (await daemon.client.send('distributeWatch', { protocol: DISTRIBUTE_PROTOCOL, id: sub.id, revision: first.revision }, { timeoutMs: 4000 })) as { ok: boolean; revision: number; final: boolean };
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
    expect(held).toMatchObject({ ok: true, revision: first.revision, final: false });
    // the kit maps its own request timeout to "not running": a client must use assertClientTimeoutFits, never rely on that message
    await expect(daemon.client.send('distributeWatch', { protocol: DISTRIBUTE_PROTOCOL, id: sub.id, revision: first.revision }, { timeoutMs: 300 })).rejects.toThrow(/timeout after 300ms/);
  });
});
