import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AllowApi } from './allowFlow.js';
import type { DeliveryMachine } from './approvalResult.js';
import { postDeliveryRetry } from './deliveryRetry.js';
import { WAKING_SHOWN_AFTER_MS } from './policyReadFlow.js';
import { wakingStore } from './wakingStore.js';

// MACH-361: "Retry delivery" is the one action whose target must be awake (nobody holds its document): the page has it woken first. A machine whose document the relay or a
// carrier holds is never woken (it installs by itself).

const SUBJECT = '00000000-0000-4000-8000-0000000b07ce';
const machine = (name: string, state: DeliveryMachine['state'], over: Partial<DeliveryMachine> = {}): DeliveryMachine => ({ uuid: `u-${name}`, name, state, code: 'unreachable', reason: 'r', next: 'n', ...over });
const answer = (machines: DeliveryMachine[]) => ({ ok: true, failed: false, text: { out: '', err: '' }, machines, retry: 'machine admin alias send' });

function scripted(script: (path: string, body: unknown) => unknown) {
  const posts: Array<{ path: string; body: unknown }> = [];
  const api: AllowApi = { elevate: async () => undefined, get: async () => ({}), post: async (path, body) => (posts.push({ path, body }), script(path, body)) };
  return { api, posts };
}

describe('postDeliveryRetry wakes the machines nobody holds a document for', () => {
  afterEach(() => vi.useRealTimers());

  it('asks /wake with ifConfigured for the offline and failed ones only, BEFORE the retry, and shows them as waking', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const shown: string[][] = [];
    const { api, posts } = scripted((path) => {
      if (path === '/wake') {
        vi.advanceTimersByTime(WAKING_SHOWN_AFTER_MS);
        shown.push(wakingStore.names());
        return { ok: true };
      }
      return answer([]);
    });
    await postDeliveryRetry(api, SUBJECT, [machine('off', 'offline'), machine('lost', 'failed'), machine('relayed', 'inbox'), machine('carried', 'offline', { heldBy: ['x', 'this machine'] }), machine('done', 'delivered')]);
    expect(posts).toEqual([
      { path: '/wake', body: { machine: 'u-off', ifConfigured: true } },
      { path: '/wake', body: { machine: 'u-lost', ifConfigured: true } },
      { path: '/delivery-retry', body: { uuid: SUBJECT } },
    ]);
    expect(shown[shown.length - 1]).toContain('lost');
    expect(wakingStore.names()).toEqual([]);
  });

  it('a failed wake does not stop the retry: its cause is told when the machine still has no document', async () => {
    const { api, posts } = scripted((path) => {
      if (path === '/wake') throw new Error('off did not answer within 60 s');
      return answer([machine('off', 'offline')]);
    });
    const out = await postDeliveryRetry(api, SUBJECT, [machine('off', 'offline')]);
    expect(posts.map((p) => p.path)).toEqual(['/wake', '/delivery-retry']);
    expect(out.notWoken).toBe('off did not wake: off did not answer within 60 s');
    expect(out.text.err).toContain('[warn] off did not wake: off did not answer within 60 s');
  });

  it('says nothing of a failed wake when the machine took the document anyway', async () => {
    const { api } = scripted((path) => {
      if (path === '/wake') throw new Error('no');
      return answer([machine('off', 'delivered')]);
    });
    const out = await postDeliveryRetry(api, SUBJECT, [machine('off', 'offline')]);
    expect(out.notWoken).toBeUndefined();
    expect(out.text.err).toBe('');
  });
});
