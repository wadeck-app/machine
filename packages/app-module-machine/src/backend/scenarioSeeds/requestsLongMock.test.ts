import { describe, expect, it } from 'vitest';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { requestsLongSeed } from '../../commons/machinesRequestsLongSeed.js';

// The scenario `requests-long-command` exists to see the Allow forms with a command that does not fit a line (decision 124): one held request of this machine and one
// of a peer are longer than 80 characters.

const P = '/api/modules/machine';
const START = 1_800_000_000_000;

describe('requests-long-command seed', () => {
  it('this machine and a peer hold requests longer than 80 characters', () => {
    const routes = requestsRoutes(requestsLongSeed(START), () => START);
    const own = (routes[`GET ${P}/requests`] as (i: unknown) => { body: { waiting: Array<{ command: string }> } })({ params: {} }).body.waiting.map((w) => w.command);
    expect(own.some((c) => c.length > 80)).toBe(true);
    const peer = (routes[`POST ${P}/requests/remote`] as (i: unknown) => { body: { waiting: Array<{ command: string }> } })({ params: {}, body: { machine: '22222222-2222-4222-8222-222222222222' } }).body.waiting.map((w) => w.command);
    expect(peer.some((c) => c.length > 80)).toBe(true);
  });
});
