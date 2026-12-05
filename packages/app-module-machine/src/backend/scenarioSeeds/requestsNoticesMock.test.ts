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
});
