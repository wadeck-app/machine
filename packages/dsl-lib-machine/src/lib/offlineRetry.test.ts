import { describe, expect, it } from 'vitest';
import type { AllowApi, AllowResult } from './allowFlow.js';
import { offlineRetryCommand, retryOfflineAllow } from './offlineRetry.js';

// Retry delivery of a policy Allow whose target was offline (#279): the daemon retained the signed policy in memory; the page asks it again, without a passphrase.

const U = '22222222-2222-4222-8222-222222222222';
const CMD = 'machine admin resend --policy C:/cfg/policies/laptop.json';
const result = (over: Partial<AllowResult> = {}): AllowResult => ({
  ok: true,
  target: { uuid: U, name: 'laptop' },
  version: 3,
  delivery: 'offline',
  deliveryText: { tone: 'warning', text: `Signed and recorded here (version 3), not delivered yet: laptop cannot be reached (connect ETIMEDOUT). It gets the policy when you press Retry delivery, or run \`${CMD}\`, while it is online` },
  ...over,
});
const m = (state: 'delivered' | 'offline') => ({ uuid: U, name: 'laptop', state, code: state === 'offline' ? 'unreachable' : 'direct', reason: state === 'offline' ? 'still offline: signed and recorded here, not delivered yet' : 'took the documents directly', next: state === 'offline' ? 'laptop cannot be reached' : 'nothing to do' });
const body = (state: 'delivered' | 'offline', over: Record<string, unknown> = {}) => ({ ok: true, subject: { uuid: U, name: 'laptop' }, failed: false, report: {}, text: { out: '[ok] Delivered directly to laptop\n', err: '' }, machines: [m(state)], retry: CMD, ...over });

function api(post: (path: string, b: unknown) => Promise<unknown>): AllowApi & { sent: Array<{ path: string; body: unknown }> } {
  const sent: Array<{ path: string; body: unknown }> = [];
  return { elevate: async () => undefined, get: async () => ({}), post: async (path, b) => (sent.push({ path, body: b }), post(path, b)), sent };
}

describe('retryOfflineAllow', () => {
  it('posts exactly {uuid} of the target and says delivered when the machine took the policy', async () => {
    const a = api(async () => body('delivered'));
    const out = await retryOfflineAllow(a, result());
    expect(a.sent).toEqual([{ path: '/wake', body: { machine: U, ifConfigured: true } }, { path: '/delivery-retry', body: { uuid: U } }]);
    expect(out.kind).toBe('delivered');
    if (out.kind === 'delivered') {
      expect(out.distribution.status).toBe('delivered');
      expect(out.distribution.machines.map((x) => x.state)).toEqual(['delivered']);
    }
  });

  it('says stillOffline, with the per-machine list in the daemon words, when the machine is still unreachable', async () => {
    const a = api(async () => body('offline', { stillOffline: [{ uuid: U, name: 'laptop' }] }));
    const out = await retryOfflineAllow(a, result());
    expect(out.kind).toBe('still-offline');
    if (out.kind === 'still-offline') {
      expect(out.names).toEqual(['laptop']);
      expect(out.distribution.machines[0]?.reason).toBe('still offline: signed and recorded here, not delivered yet');
    }
  });

  it('a 409 nothing-retained (daemon restarted) is its own answer with the daemon message and the CLI command of the Allow', async () => {
    const a = api(async () => {
      throw Object.assign(new Error('this machine keeps no documents to send again for x: restarted. Run `machine admin resend x` in a terminal'), { kind: 'nothing-retained' });
    });
    const out = await retryOfflineAllow(a, result());
    expect(out.kind).toBe('nothing-retained');
    if (out.kind === 'nothing-retained') {
      expect(out.command).toBe(CMD);
      expect(out.message).toMatch(/restarted/);
    }
  });

  it('the REAL fetcher of the shell throws an Error with {status} only (no reason, no kind): a 409 with the daemon wording of "nothing retained" is still recognised', async () => {
    const a = api(async () => {
      throw Object.assign(new Error(`this machine keeps no documents to send again for ${U}: the daemon keeps them only in memory, they are lost when the daemon restarts. Run \`machine admin resend ${U}\` in a terminal`), { status: 409 });
    });
    const out = await retryOfflineAllow(a, result());
    expect(out.kind).toBe('nothing-retained');
    if (out.kind === 'nothing-retained') {
      expect(out.command).toBe(CMD);
    }
  });

  it('another 409 (no admin token) without a reason is NOT taken for "nothing retained"', async () => {
    const a = api(async () => {
      throw Object.assign(new Error('no admin relay token: run machine admin login'), { status: 409 });
    });
    await expect(retryOfflineAllow(a, result())).rejects.toThrow(/no admin relay token/);
  });

  it('any other refusal is thrown with its sentence (no admin token, expired document...)', async () => {
    const a = api(async () => {
      throw Object.assign(new Error('no admin relay token: run machine admin login'), { kind: 'no-admin-token' });
    });
    await expect(retryOfflineAllow(a, result())).rejects.toThrow(/no admin relay token/);
  });

  it('an answer of another shape is a loud error naming the version mismatch', async () => {
    await expect(retryOfflineAllow(api(async () => ({ ok: true })), result())).rejects.toThrow(/not the same version/);
  });
});

describe('offlineRetryCommand', () => {
  it('is the command of the offline sentence of the daemon', () => {
    expect(offlineRetryCommand(result())).toBe(CMD);
  });
  it('without the sentence (an older daemon) there is no command to name: undefined, never a placeholder', () => {
    expect(offlineRetryCommand(result({ deliveryText: undefined }))).toBeUndefined();
  });
});
