import { describe, expect, it } from 'vitest';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { requestsHistorySeed } from '../../commons/machinesRequestsHistorySeed.js';

// The scenario `requests-history` exists to see "Clear history" on a page with a history (scripts/check-layout.mjs presses it).

const P = '/api/modules/machine';
const START = 1_800_000_000_000;

describe('requests-history seed', () => {
  it('lists ten entries, newest first, each with its epoch seconds `at`', () => {
    const routes = requestsRoutes(requestsHistorySeed(START), () => START);
    const body = (routes[`GET ${P}/requests`] as (i: unknown) => { body: { history: Array<{ at: number; whenText: string }>; historyTotal: number } })({ params: {} }).body;
    expect(body.history).toHaveLength(10);
    expect(body.historyTotal).toBe(10);
    const ats = body.history.map((h) => h.at);
    expect(ats).toEqual([...ats].sort((a, b) => b - a));
    expect(ats[0]).toBe(START / 1000 - 20);
    expect(body.history[0]?.whenText).toBe('20 s ago');
  });
});
