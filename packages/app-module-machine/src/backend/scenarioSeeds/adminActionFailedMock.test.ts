import { describe, expect, it } from 'vitest';
import { adminActionFailedAnswer } from '../../commons/adminActionFailedMock.js';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { requestsSeed } from '../../commons/machinesRequestsSeeds.js';
import { MODULE_PREFIX } from '../../commons/mockRoutes.js';

// `POST /admin-action-failed` in the scenarios (decision 125): the same shape as the real route, so a page that sends something else fails here too.

const REPORT = { action: 'allow', stage: 'derive', reason: 'not-signable', message: 'token 2 is not a valid fixed word', target: { name: 'mac-m2' }, shell: 'sh', command: 'git <name>' };

describe('adminActionFailedAnswer', () => {
  it('answers ok to a bounded report', () => {
    expect(adminActionFailedAnswer(REPORT)).toEqual({ status: 200, body: { ok: true } });
  });

  it.each([
    ['a field outside the list (a passphrase, a via)', { ...REPORT, via: 'cli' }],
    ['no message', { ...REPORT, message: '  ' }],
    ['a stage that is not one', { ...REPORT, stage: 'later' }],
    ['a reason that is not a code', { ...REPORT, reason: 'Not A Code' }],
    ['a list', []],
  ])('refuses %s with a 400 that names the rule', (_name, body) => {
    const out = adminActionFailedAnswer(body);
    expect(out.status).toBe(400);
    expect((out.body as { error: string }).error).toContain('expected');
  });
});

describe('the Requests page scenarios', () => {
  it('serve the route under the module prefix', () => {
    const routes = requestsRoutes(requestsSeed('requests-two-peers', Date.now()));
    const handler = routes[`POST ${MODULE_PREFIX}/admin-action-failed`];
    expect(handler).toBeDefined();
    expect(handler?.({ params: {}, body: REPORT })).toEqual({ status: 200, body: { ok: true } });
  });
});
