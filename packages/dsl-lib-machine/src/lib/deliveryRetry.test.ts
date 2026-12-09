import { describe, expect, it } from 'vitest';
import type { AllowApi } from './allowFlow.js';
import { postDeliveryRetry, readDeliveryAnswer } from './deliveryRetry.js';

const U = '11111111-1111-4111-8111-111111111111';
const machine = (state: 'delivered' | 'offline') => ({ uuid: U, name: 'laptop', state, code: state === 'offline' ? 'unreachable' : 'direct', reason: state === 'offline' ? 'still offline: signed and recorded here, not delivered yet' : 'took the documents directly', next: 'nothing to do' });
const answer = (over: Record<string, unknown> = {}) => ({ ok: true, subject: { uuid: U, name: 'laptop' }, failed: false, report: {}, text: { out: '', err: '' }, machines: [machine('offline')], retry: 'machine admin distribute --policy f', ...over });

describe('readDeliveryAnswer: stillOffline (#279)', () => {
  it('keeps the machines the retry could not reach, as {uuid, name}', () => {
    const read = readDeliveryAnswer(answer({ stillOffline: [{ uuid: U, name: 'laptop' }] }));
    expect(read?.stillOffline).toEqual([{ uuid: U, name: 'laptop' }]);
  });

  it('has none when the daemon sends none (an older daemon, or everything delivered)', () => {
    expect(readDeliveryAnswer(answer())?.stillOffline).toBeUndefined();
  });

  it('refuses a stillOffline of another shape instead of half-reading it', () => {
    expect(readDeliveryAnswer(answer({ stillOffline: [{ uuid: 1 }] }))).toBeUndefined();
    expect(readDeliveryAnswer(answer({ stillOffline: 'laptop' }))).toBeUndefined();
  });
});

describe('postDeliveryRetry: the answer carries stillOffline', () => {
  it('is returned with the machines', async () => {
    const api: AllowApi = { elevate: async () => undefined, get: async () => ({}), post: async () => answer({ stillOffline: [{ uuid: U, name: 'laptop' }] }) };
    expect((await postDeliveryRetry(api, U)).stillOffline).toEqual([{ uuid: U, name: 'laptop' }]);
  });
});
