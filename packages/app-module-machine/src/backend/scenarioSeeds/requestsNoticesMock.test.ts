import { describe, expect, it } from 'vitest';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { requestsNoticesSeed } from '../../commons/machinesRequestsNoticesSeed.js';

// The scenario `requests-notices` exists to see the rows other machines REPORTED (held and refused notices) without unlocking the key: the layout check of the tables
// (scripts/check-layout.mjs) needs a page that shows the note of a notice row.

const P = '/api/modules/machine';
const START = 1_800_000_000_000;

describe('requests-notices seed', () => {
  it('the list holds a held and a refused notice of thinkcentre, in the shape of the backend', () => {
    const routes = requestsRoutes(requestsNoticesSeed(START), () => START);
    const body = (routes[`GET ${P}/requests`] as (i: unknown) => { body: { notices: Array<Record<string, unknown>> } })({ params: {} }).body;
    expect(body.notices.map((n) => n['state']).sort()).toEqual(['held', 'refused']);
    for (const n of body.notices) {
      expect(n).toMatchObject({ machineName: 'thinkcentre', machine: '22222222-2222-4222-8222-222222222222', commandTruncated: false });
      expect(typeof n['id']).toBe('string');
      expect(typeof n['receivedAt']).toBe('number');
    }
  });

  // The Expired section (held requests past their deadline, no end notice) has no other scenario: the look of its rows (long command, wrapping, Dismiss) needs one.
  it('the list holds two expired notices of thinkcentre, one with a long command', () => {
    const routes = requestsRoutes(requestsNoticesSeed(START), () => START);
    const body = (routes[`GET ${P}/requests`] as (i: unknown) => { body: { expired: Array<Record<string, unknown>> } })({ params: {} }).body;
    expect(body.expired).toHaveLength(2);
    expect(body.expired.some((n) => String(n['command']).length > 80)).toBe(true);
  });

  // The page replaces the notices of a machine by its live rows when that machine answers (the unsigned peek is pulled at once): a scenario meant to show the Reported rows must leave thinkcentre unanswering (#265).
  it('thinkcentre answers neither the peek nor the signed list, so that its reported rows stay on the page', () => {
    const routes = requestsRoutes(requestsNoticesSeed(START), () => START);
    const call = (r: string) => (routes[`POST ${P}/${r}`] as (i: unknown) => { status: number }) ({ params: {}, body: { machine: '22222222-2222-4222-8222-222222222222' } });
    expect(call('requests/peek').status).toBe(502);
    expect(call('requests/remote').status).toBe(502);
  });
});
