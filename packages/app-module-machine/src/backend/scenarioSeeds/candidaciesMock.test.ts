import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseAdminLogin } from '../../../../dsl-lib-machine/src/lib/adminLoginFlow.js';
import type { CandidaciesState, RelayCandidacy } from '../../commons/candidaciesState.js';
import { candidaciesRoutes } from '../../commons/candidaciesMock.js';
import { MODULE_PREFIX, type MockResponse, type MockRoutes } from '../../commons/mockRoutes.js';
import type { ApproveAnswer, ApproveContextAnswer, ApproveRequest, CandidaciesAnswer, DistributeAnswer, ErrorBody } from '../../commons/routeContracts.js';

// The routes of the Candidacies page on mock data (what the dev-only scenarios serve): the pure state machine behind seven routes, with the state kept in the closure.
// The state machine itself is proved against the REAL routes in seeds.test.ts; here: every route is answered, and what the user does changes what the next GET returns.

const SEEDS_DIR = fileURLToPath(new URL('../../commons/scenarioSeeds/', import.meta.url));
const seed = (name: string): CandidaciesState => JSON.parse(readFileSync(`${SEEDS_DIR}${name}.json`, 'utf8')) as CandidaciesState;

const CLOCK_START = 2_000_000_000;
const full = (key: string): string => `${key.split(' ')[0]} ${MODULE_PREFIX}${key.slice(key.indexOf(' ') + 1)}`;
const make = (name: string, clock: { now: number } = { now: CLOCK_START }): MockRoutes => candidaciesRoutes(seed(name), () => clock.now);
const call = (routes: MockRoutes, key: string, params: Record<string, string> = {}, body?: unknown): MockResponse => {
  const handler = routes[full(key)];
  expect(handler, `the scenario answers no route ${key}`).toBeDefined();
  return (handler as NonNullable<typeof handler>)({ params, body });
};
const list = (routes: MockRoutes): CandidaciesAnswer => call(routes, 'GET /candidacies').body as CandidaciesAnswer;
const approveBody = (c: RelayCandidacy): ApproveRequest => ({
  approval: { v: 2, random: c.random, sealed: 'c2VhbGVk' },
  adminImport: { registration: { body: { uuid: c.uuid }, signature: 'x' }, sealedPairSecret: 'c2VhbGVk', adminUuid: '11111111-1111-4111-8111-111111111111', candidateUuid: c.uuid, random: c.random },
});
const first = (name: string): RelayCandidacy => seed(name).candidacies[0] as RelayCandidacy;

describe('the routes of the Candidacies page', () => {
  it('answers exactly the twelve routes the page calls plus the count of the Requests tab, under the module prefix', () => {
    expect(Object.keys(make('one-pending')).sort()).toEqual(
      [
        'GET /candidacies',
        'GET /admin-identity',
        'GET /admin-key',
        'GET /approve-context/:uuid',
        'POST /candidacies/:id/approve',
        'POST /candidacies/:id/reject',
        'POST /approve-distribute',
        'POST /delivery-retry',
        'POST /admin-action-failed',
        'POST /approval-codes',
        'GET /admin-login',
        'POST /admin-login',
        'POST /admin-login/cancel',
        'GET /requests',
      ]
        .map(full)
        .sort(),
    );
  });

  it('GET /candidacies lists the seed with ages that follow the clock of the browser, not the one written in the seed', () => {
    const clock = { now: CLOCK_START };
    const routes = make('one-pending', clock);
    expect(list(routes).candidacies.map((r) => [r.name, r.ageText, r.canApprove])).toEqual([['mac-m2', '4 min', true]]);
    clock.now += 600;
    // 10 minutes later: 14 minutes old, still decidable (15 minutes of life); 10 more and it is expired.
    expect(list(routes).candidacies[0]).toMatchObject({ ageText: '14 min', canDecide: true });
    clock.now += 600;
    expect(list(routes).candidacies[0]).toMatchObject({ canDecide: false, canApprove: false });
  });

  it('GET /admin-key hands the envelope of the throwaway scenario key', () => {
    const answer = call(make('one-pending'), 'GET /admin-key');
    expect(answer.status).toBe(200);
    expect(JSON.parse((answer.body as { file: string }).file)).toMatchObject({ v: 2, hint: expect.stringContaining('scenario key') });
  });

  it('GET /approve-context/:uuid answers the context of the candidate; a bad uuid is a 400 with the fix', () => {
    const routes = make('one-pending');
    const context = call(routes, 'GET /approve-context/:uuid', { uuid: first('one-pending').uuid as string });
    expect(context.status).toBe(200);
    expect((context.body as ApproveContextAnswer).adminMachine.name).toBe('midgard2');
    const bad = call(routes, 'GET /approve-context/:uuid', { uuid: 'nope' });
    expect(bad.status).toBe(400);
    expect((bad.body as ErrorBody).error).toContain('/approve-context/<uuid>');
  });

  it('Approve changes the next GET: the row is approved, no longer decidable, and the candidate is trusted in the next context', () => {
    const routes = make('one-pending');
    const c = first('one-pending');
    const done = call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c));
    expect(done.status).toBe(200);
    expect((done.body as ApproveAnswer).imported).toEqual({ uuid: c.uuid, name: 'mac-m2' });
    expect(list(routes).candidacies[0]).toMatchObject({ relayStatus: 'approved', canDecide: false, canApprove: false, statusText: 'Approved by the admin (relay status: approved)' });
    expect((call(routes, 'GET /approve-context/:uuid', { uuid: c.uuid as string }).body as ApproveContextAnswer).candidate.trusted).toBe(true);
    // A second approve of the same row is refused by the state, as the relay would.
    expect(call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c)).status).toBe(409);
  });

  it('Reject answers a message that names the machine when the page sends its name (the id otherwise)', () => {
    const a = first('several-pending');
    const named = call(make('several-pending'), 'POST /candidacies/:id/reject', { id: a.id }, { name: a.name });
    expect((named.body as { message: string }).message).toBe(`${a.name} rejected: the candidate is told on its next check`);
    const bare = call(make('several-pending'), 'POST /candidacies/:id/reject', { id: a.id });
    expect((bare.body as { message: string }).message).toBe(`Candidacy ${a.id} rejected: the candidate is told on its next check`);
  });

  it('Reject removes the row from the next GET, and rejecting it again is a 404', () => {
    const routes = make('several-pending');
    const a = first('several-pending');
    expect(list(routes).count).toBe(2);
    expect(call(routes, 'POST /candidacies/:id/reject', { id: a.id }).status).toBe(200);
    const after = list(routes);
    expect(after.count).toBe(1);
    expect(after.candidacies.map((r) => r.id)).not.toContain(a.id);
    expect(call(routes, 'POST /candidacies/:id/reject', { id: a.id }).status).toBe(404);
  });

  it('POST /approval-codes keeps the code: the next GET lists it and the last step shows it', () => {
    const routes = make('one-pending');
    const c = first('one-pending');
    call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c));
    expect(call(routes, 'POST /approval-codes', {}, { uuid: c.uuid, name: 'mac-m2', code: '12345 67890 12345 67890 12345' }).status).toBe(200);
    const after = list(routes);
    expect(after.approvals.map((a) => [a.name, a.code])).toEqual([['mac-m2', '12345 67890 12345 67890 12345']]);
    expect(after.timeline[4]?.description).toContain('12345 67890 12345 67890 12345');
    expect(call(routes, 'POST /approval-codes', {}, { uuid: c.uuid }).status).toBe(400);
  });

  it('POST /approve-distribute answers the delivery the scenario planned, but only after the approval (409 before)', () => {
    const routes = make('approve-result-partial');
    const c = first('approve-result-partial');
    const body = { candidateUuid: c.uuid, documents: [], noticeRecipients: null };
    expect(call(routes, 'POST /approve-distribute', {}, body).status).toBe(409);
    call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c));
    const out = call(routes, 'POST /approve-distribute', {}, body);
    expect(out.status).toBe(200);
    expect((out.body as DistributeAnswer).machines.map((m) => m.state)).toEqual(['inbox', 'delivered']);
  });

  it('POST /delivery-retry: an OFFLINE machine (no relay) is kept by the daemon; the first retry delivers it directly (nothing failed before, nothing stored on a relay), then nothing is retained', () => {
    const routes = make('approve-result-offline');
    const c = first('approve-result-offline');
    const body = { candidateUuid: c.uuid, documents: [], noticeRecipients: null };
    call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c));
    const planned = call(routes, 'POST /approve-distribute', {}, body).body as DistributeAnswer;
    expect([planned.failed, planned.machines.map((m) => [m.name, m.state])]).toEqual([false, [['thinkcentre', 'offline'], ['mac-m2', 'delivered']]]);
    const answer = call(routes, 'POST /delivery-retry', {}, { uuid: c.uuid }).body as DistributeAnswer;
    expect([answer.failed, answer.machines.map((m) => [m.name, m.state, m.code])]).toEqual([false, [['thinkcentre', 'delivered', 'direct'], ['mac-m2', 'delivered', 'direct']]]);
    expect(answer.text.out).toContain('Delivered directly to thinkcentre');
    expect((call(routes, 'POST /delivery-retry', {}, { uuid: c.uuid }).body as ErrorBody).kind).toBe('nothing-retained');
  });

  it('POST /delivery-retry: after a failed delivery the first retry delivers everything (all machines told, none failed), then nothing is retained (409)', () => {
    const routes = make('approve-result-failed');
    const c = first('approve-result-failed');
    const body = { candidateUuid: c.uuid, documents: [], noticeRecipients: null };
    call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c));
    const failed = call(routes, 'POST /approve-distribute', {}, body).body as DistributeAnswer;
    expect([failed.failed, failed.machines.map((m) => m.state)]).toEqual([true, ['failed', 'failed']]);
    const out = call(routes, 'POST /delivery-retry', {}, { uuid: c.uuid });
    expect(out.status).toBe(200);
    const answer = out.body as DistributeAnswer;
    expect([answer.ok, answer.failed, answer.text.err]).toEqual([true, false, '']);
    expect(answer.subject.uuid).toBe(c.uuid);
    expect(answer.machines.map((m) => [m.name, m.state])).toEqual(failed.machines.map((m) => [m.name, 'inbox']));
    expect(out.delayMs).toBeGreaterThan(0);
    const again = call(routes, 'POST /delivery-retry', {}, { uuid: c.uuid });
    expect([again.status, (again.body as ErrorBody).kind]).toEqual([409, 'nothing-retained']);
    expect((again.body as ErrorBody).error).toContain(`machine admin distribute ${c.uuid}`);
  });

  it('POST /delivery-retry: a machine that refused (older build) is kept for the retry too: the retry delivers it directly, then nothing is retained (409)', () => {
    const routes = make('approve-result-refused');
    const c = first('approve-result-refused');
    const body = { candidateUuid: c.uuid, documents: [], noticeRecipients: null };
    call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c));
    const refused = call(routes, 'POST /approve-distribute', {}, body).body as DistributeAnswer;
    expect([refused.failed, refused.machines.map((m) => [m.state, m.code])]).toEqual([false, [['inbox', 'peer-too-old'], ['delivered', 'direct']]]);
    const answer = call(routes, 'POST /delivery-retry', {}, { uuid: c.uuid }).body as DistributeAnswer;
    expect(answer.machines.map((m) => [m.name, m.state, m.code])).toEqual(refused.machines.map((m) => [m.name, 'delivered', 'direct']));
    expect(answer.machines.some((m) => m.cause !== undefined)).toBe(false);
    expect(((call(routes, 'POST /delivery-retry', {}, { uuid: c.uuid }).body) as ErrorBody).kind).toBe('nothing-retained');
  });

  it('POST /delivery-retry: nothing is retained before a failed delivery (a delivery that did not fail leaves nothing to retry), and the body is exactly { uuid }', () => {
    const routes = make('approve-result-partial');
    const c = first('approve-result-partial');
    expect(call(routes, 'POST /delivery-retry', {}, { uuid: c.uuid }).status).toBe(409);
    call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c));
    call(routes, 'POST /approve-distribute', {}, { candidateUuid: c.uuid, documents: [], noticeRecipients: null });
    expect(call(routes, 'POST /delivery-retry', {}, { uuid: c.uuid }).status).toBe(409);
    for (const bad of [undefined, {}, { uuid: 'nope' }, { uuid: c.uuid, extra: 1 }]) {
      const out = call(routes, 'POST /delivery-retry', {}, bad);
      expect([out.status, (out.body as ErrorBody).kind]).toEqual([400, 'bad_request']);
    }
  });

  it('a relay error seed fails every relay route with the error body of the real backend (503 / 502, the fix in the message)', () => {
    for (const [name, status, kind] of [['relay-error-503', 503, 'relay_not_configured'], ['relay-unreachable-502', 502, 'relay_error']] as const) {
      const routes = make(name);
      const answer = call(routes, 'GET /candidacies');
      expect([answer.status, (answer.body as ErrorBody).kind]).toEqual([status, kind]);
      expect((answer.body as ErrorBody).message).toBe((answer.body as ErrorBody).error);
      expect(call(routes, 'POST /candidacies/:id/reject', { id: 'cand-x-01' }).status).toBe(status);
    }
  });

  it('the writes carry a small delay so the busy state of the page can be seen', () => {
    const routes = make('one-pending');
    const c = first('one-pending');
    expect(call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c)).delayMs).toBeGreaterThan(0);
  });

  // approve-slow-sign: the signature and the delivery routes answer late so the busy lines of the dialog (signing, sending) can be seen and photographed.
  it('a slow write delay makes approve and approve-distribute answer after that delay, the other routes keep their own', () => {
    const routes = candidaciesRoutes(seed('approve-result-delivered'), () => CLOCK_START, { writeDelayMs: 10_000 });
    const c = first('approve-result-delivered');
    expect(call(routes, 'POST /candidacies/:id/approve', { id: c.id }, approveBody(c)).delayMs).toBe(10_000);
    expect(call(routes, 'POST /approve-distribute', {}, { random: c.random }).delayMs).toBe(10_000);
    expect(call(routes, 'GET /candidacies').delayMs).toBeLessThan(1000);
    expect(call(routes, 'POST /candidacies/:id/reject', { id: c.id }).delayMs).toBeLessThan(1000);
  });

  it('two instances of the same seed do not share their state (Reset starts again)', () => {
    const a = make('one-pending');
    const b = make('one-pending');
    call(a, 'POST /candidacies/:id/reject', { id: first('one-pending').id });
    expect(list(a).count).toBe(0);
    expect(list(b).count).toBe(1);
  });
});

describe('the relay login started from the page (scenario relay-error-503: no admin relay token)', () => {
  const login = (routes: MockRoutes, key: 'GET /admin-login' | 'POST /admin-login' | 'POST /admin-login/cancel'): MockResponse => call(routes, key);
  const stateOf = (answer: MockResponse): string => parseAdminLogin(answer.body).state;

  it('nothing started: idle. Start: the code to compare, parsed by the page as the daemon would answer it', () => {
    const routes = make('relay-error-503');
    expect(stateOf(login(routes, 'GET /admin-login'))).toBe('idle');
    const started = login(routes, 'POST /admin-login');
    expect(started.status).toBe(200);
    expect(parseAdminLogin(started.body)).toMatchObject({ state: 'waiting', userCode: 'ADMN-7K42', label: 'midgard2 admin' });
    expect(started.delayMs).toBeGreaterThan(0);
  });

  it('while the admin has not confirmed the list still fails; once the clock passes the confirmation, the status is approved and the list loads', () => {
    const clock = { now: CLOCK_START };
    const routes = make('relay-error-503', clock);
    login(routes, 'POST /admin-login');
    clock.now += 3;
    expect(stateOf(login(routes, 'GET /admin-login'))).toBe('waiting');
    expect(call(routes, 'GET /candidacies').status).toBe(503);
    clock.now += 10;
    expect(stateOf(login(routes, 'GET /admin-login'))).toBe('approved');
    const after = call(routes, 'GET /candidacies');
    expect(after.status).toBe(200);
    expect((after.body as CandidaciesAnswer).count).toBe(0);
  });

  it('start twice while waiting is the same request; Cancel goes back to idle and the list still fails', () => {
    const routes = make('relay-error-503');
    const a = parseAdminLogin(login(routes, 'POST /admin-login').body);
    const b = parseAdminLogin(login(routes, 'POST /admin-login').body);
    expect(b).toEqual(a);
    expect(stateOf(login(routes, 'POST /admin-login/cancel'))).toBe('idle');
    expect(stateOf(login(routes, 'GET /admin-login'))).toBe('idle');
    expect(call(routes, 'GET /candidacies').status).toBe(503);
  });

  it('a scenario that already holds a token refuses the start like the daemon (409 already-configured, nothing replaced)', () => {
    for (const name of ['one-pending', 'relay-unreachable-502', 'internal-error-500']) {
      const out = login(make(name), 'POST /admin-login');
      expect([out.status, (out.body as ErrorBody).kind], name).toEqual([409, 'already-configured']);
      expect((out.body as ErrorBody).message).toBe((out.body as ErrorBody).error);
    }
  });
});

describe('the internal error scenario', () => {
  it('every relay route fails with the error body of an unexpected exception of the backend (500, internal)', () => {
    const routes = make('internal-error-500');
    const answer = call(routes, 'GET /candidacies');
    expect([answer.status, (answer.body as ErrorBody).kind]).toEqual([500, 'internal']);
    expect((answer.body as ErrorBody).message).toBe((answer.body as ErrorBody).error);
  });
});
