import { describe, expect, it } from 'vitest';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { requestsSeed } from '../../commons/machinesRequestsSeeds.js';
import { MODULE_PREFIX } from '../../commons/mockRoutes.js';

// `GET /hold-progress/:machine/:id` in the scenarios: without it an Allow of a scenario never reaches Released (the page asks the real daemon, which does not know the
// request) and the success state of the card cannot be seen. The first question of an id starts a 6 s hold, then it ends allowed (denied for the command the target is said to refuse).

const REFUSED_COMMAND = 'systemctl status nginx';

describe('the hold-progress route of the Requests scenarios', () => {
  it('answers held for 6 s after the first question of an id, then ended allowed; every id has its own clock', () => {
    let now = 1_000_000;
    const routes = requestsRoutes(requestsSeed('requests-two-peers', now), () => now);
    const handler = routes[`GET ${MODULE_PREFIX}/hold-progress/:machine/:id`];
    expect(handler).toBeDefined();
    const ask = (id: string) => handler?.({ params: { machine: 'self', id }, body: undefined })?.body;
    expect(ask('aaaa1111')).toEqual({ state: 'held' });
    now += 5_000;
    expect(ask('aaaa1111')).toEqual({ state: 'held' });
    expect(ask('bbbb2222')).toEqual({ state: 'held' });
    now += 1_500;
    expect(ask('aaaa1111')).toEqual({ state: 'ended', outcome: 'allowed' });
    expect(ask('bbbb2222')).toEqual({ state: 'held' });
  });
});

describe('the refusal of the target in the scenarios', () => {
  it('ends denied (not released) for the held requests of the command the target is said to refuse, so the failed card can be seen', () => {
    let now = 1_000_000;
    const seed = requestsSeed('requests-two-peers', now);
    const refused = Object.values(seed.byMachine).flatMap((m) => m.held).filter((h) => h.command === REFUSED_COMMAND);
    const allowed = Object.values(seed.byMachine).flatMap((m) => m.held).filter((h) => h.command !== REFUSED_COMMAND);
    expect(refused.length).toBeGreaterThan(0);
    expect(allowed.length).toBeGreaterThan(0);
    const routes = requestsRoutes(seed, () => now);
    const handler = routes[`GET ${MODULE_PREFIX}/hold-progress/:machine/:id`];
    const ask = (id: string) => handler?.({ params: { machine: 'self', id }, body: undefined })?.body;
    [...refused, ...allowed].forEach((h) => ask(h.id));
    now += 7_000;
    refused.forEach((h) => expect(ask(h.id)).toEqual({ state: 'ended', outcome: 'denied' }));
    allowed.forEach((h) => expect(ask(h.id)).toEqual({ state: 'ended', outcome: 'allowed' }));
  });
});
