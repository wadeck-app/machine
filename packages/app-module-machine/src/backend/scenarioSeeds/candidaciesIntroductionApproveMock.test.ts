import { isRecord } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { readIntroductionCandidates } from '../../../../dsl-lib-machine/src/lib/introductionFlow.js';
import { INTRODUCTION_SEED_NAMES, introductionRoutes, type IntroductionSeedName } from '../../commons/candidaciesIntroductionMock.js';
import type { CandidaciesState } from '../../commons/candidaciesState.js';
import approveResultDelivered from '../../commons/scenarioSeeds/approve-result-delivered.json';
import { MODULE_PREFIX, type MockResponse, type MockRoutes } from '../../commons/mockRoutes.js';

// "Add a machine": approving or rejecting the machine that joined, on mock data (the dev-only scenarios). The routes answer what the real ones answer (introductionCandidatesRoutes.test.ts
// proves those): the page reads both with the same functions. The window closes at the first decision, like the daemon; the decision of an approval is followed by the delivery the scenario plans.

const CLOCK_START = 2_000_000_000;
const MAC_M2 = '33333333-3333-4333-8333-333333333333';
const full = (key: string): string => `${key.split(' ')[0]} ${MODULE_PREFIX}${key.slice(key.indexOf(' ') + 1)}`;
const make = (name: IntroductionSeedName, clock: { now: number } = { now: CLOCK_START }): MockRoutes => introductionRoutes(name, () => clock.now, approveResultDelivered as CandidaciesState);
const call = (routes: MockRoutes, key: string, params: Record<string, string> = {}, body?: unknown): MockResponse => {
  const handler = routes[full(key)];
  expect(handler, `the scenario answers no route ${key}`).toBeDefined();
  return (handler as NonNullable<typeof handler>)({ params, body });
};
const candidates = async (routes: MockRoutes) => readIntroductionCandidates({ get: async () => call(routes, 'GET /introduction/candidates').body } as never);
const status = (routes: MockRoutes): Record<string, unknown> => {
  const body = call(routes, 'GET /introduction').body;
  if (!isRecord(body)) {
    throw new Error('GET /introduction answered a body that is not an object');
  }
  return body;
};

/** What the page posts to approve: the real crypto is not needed, the mock reads the shape and the identity of the candidate. */
const approvalBody = async (routes: MockRoutes, over: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
  const [row] = await candidates(routes);
  return { approval: { v: 2, random: row?.random, sealed: 'c2VhbGVk' }, adminImport: { registration: { body: { uuid: row?.uuid }, signature: 'x' }, sealedPairSecret: 'c2VhbGVk', adminUuid: '11111111-1111-4111-8111-111111111111', candidateUuid: row?.uuid, random: row?.random }, ...over };
};
const APPROVE = (_id: string): string => 'POST /introduction/candidates/:id/approve';

describe('the approval routes of Add a machine on mock data', () => {
  it('names the eight seeds', () => {
    expect([...INTRODUCTION_SEED_NAMES]).toEqual([
      'introduction-open',
      'introduction-candidate-waiting',
      'introduction-open-after-reload',
      'introduction-approve-delivered',
      'introduction-approve-delivery-failed',
      'introduction-approve-not-connected',
      'introduction-failure-cap',
      'introduction-expired',
    ]);
  });

  it('without the state of an approval only the three routes of the window are answered (the relay scenarios never override the routes of their own approval)', () => {
    expect(Object.keys(introductionRoutes('introduction-open', () => CLOCK_START)).sort()).toEqual(['GET /introduction', 'POST /introduction', 'POST /introduction/close'].map(full).sort());
  });

  it('with it, the routes of the approval too: the list of the window, approve, reject, and what the signing flow needs', () => {
    expect(Object.keys(make('introduction-open')).sort()).toEqual(
      [
        'GET /introduction',
        'POST /introduction',
        'POST /introduction/close',
        'GET /introduction/candidates',
        'POST /introduction/candidates/:id/approve',
        'POST /introduction/candidates/:id/reject',
        'GET /admin-identity',
        'GET /admin-key',
        'GET /approve-context/:uuid',
        'POST /approval-codes',
        'POST /approve-distribute',
        'POST /delivery-retry',
      ]
        .map(full)
        .sort(),
    );
  });

  it('lists nothing until the machine joins, then a row the page reads with its own parser (key, random, code, source)', async () => {
    const clock = { now: CLOCK_START };
    const routes = make('introduction-candidate-waiting', clock);
    call(routes, 'POST /introduction');
    expect(await candidates(routes)).toEqual([]);
    clock.now += 10;
    const [row] = await candidates(routes);
    expect(row).toMatchObject({ name: 'mac-m2', uuid: MAC_M2, source: 'introduction', problems: [] });
    expect(row?.identityPublicKey).toBeTruthy();
    expect(row?.random).toBeTruthy();
    expect(row?.code).toMatch(/^[A-Z0-9-]+$/);
    // The row is the machine of the status.
    expect((status(routes)['candidate'] as { id: string }).id).toBe(row?.id);
  });

  it('approve: 200, the window closes at this first decision (decided), the machine is trusted so its documents can follow, and a second decision is refused', async () => {
    const routes = make('introduction-approve-delivered');
    const [row] = await candidates(routes);
    const id = (row as { id: string }).id;
    const approved = call(routes, APPROVE(id), { id }, await approvalBody(routes));
    expect(approved.status ?? 200).toBe(200);
    expect(approved.body).toMatchObject({ ok: true, id, imported: { uuid: MAC_M2, name: 'mac-m2' } });
    expect(status(routes)).toMatchObject({ open: false, closedBecause: 'decided' });
    expect(await candidates(routes)).toEqual([]);
    const delivered = call(routes, 'POST /approve-distribute', {}, { candidateUuid: MAC_M2, documents: [], noticeRecipients: null, introductionId: id });
    expect(delivered.status ?? 200).toBe(200);
    expect(delivered.body).toMatchObject({ ok: true, failed: false });
    const again = call(routes, APPROVE(id), { id }, await approvalBody(routes, { approval: { v: 2, random: 'x', sealed: 'y' } }));
    expect(again.status).toBeGreaterThanOrEqual(400);
  });

  it('approve refuses what the real route refuses: no import (null), an extra field, a random that differs, an id the window does not list', async () => {
    const routes = make('introduction-approve-delivered');
    const [row] = await candidates(routes);
    const id = (row as { id: string }).id;
    const good = await approvalBody(routes);
    expect(call(routes, APPROVE(id), { id }, { ...good, adminImport: null }).status).toBe(400);
    expect(call(routes, APPROVE(id), { id }, { ...good, passphrase: 'x' }).status).toBe(400);
    const wrongRandom = call(routes, APPROVE(id), { id }, { ...good, approval: { v: 2, random: 'bm90LXRoZS1yYW5kb20', sealed: 'c2VhbGVk' } });
    expect(wrongRandom.status).toBe(409);
    expect(wrongRandom.body).toMatchObject({ kind: 'random_mismatch' });
    const unknown = call(routes, APPROVE('other'), { id: 'other' }, good);
    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ kind: 'not_found' });
    // Nothing was decided by the refusals.
    expect(status(routes)).toMatchObject({ open: true });
  });

  it('approve-distribute accepts the introductionId the page sends with the documents of the new machine (and still refuses another extra field)', async () => {
    const routes = make('introduction-approve-delivered');
    const [row] = await candidates(routes);
    const id = (row as { id: string }).id;
    call(routes, APPROVE(id), { id }, await approvalBody(routes));
    expect(call(routes, 'POST /approve-distribute', {}, { candidateUuid: MAC_M2, documents: [], noticeRecipients: null, introductionId: id }).status ?? 200).toBe(200);
    expect(call(routes, 'POST /approve-distribute', {}, { candidateUuid: MAC_M2, documents: [], noticeRecipients: null, passphrase: 'x' }).status).toBe(400);
  });

  it('reject: 200 with the sentence of the real route, the window closes (decided), nothing is trusted', async () => {
    const routes = make('introduction-approve-delivered');
    const [row] = await candidates(routes);
    const id = (row as { id: string }).id;
    const out = call(routes, 'POST /introduction/candidates/:id/reject', { id }, { name: 'mac-m2' });
    expect(out.status ?? 200).toBe(200);
    expect(out.body).toMatchObject({ ok: true, id, message: 'mac-m2 rejected: the candidate is told now, and the window is closed' });
    expect(status(routes)).toMatchObject({ open: false, closedBecause: 'decided' });
    expect(await candidates(routes)).toEqual([]);
    expect(call(routes, 'POST /approve-distribute', {}, { candidateUuid: MAC_M2, documents: [], noticeRecipients: null }).status).toBe(409);
  });

  it('introduction-approve-delivery-failed: the approval stands, the delivery to the new machine failed with its cause and the command, and Retry delivery delivers it', async () => {
    const routes = make('introduction-approve-delivery-failed');
    const [row] = await candidates(routes);
    const id = (row as { id: string }).id;
    call(routes, APPROVE(id), { id }, await approvalBody(routes));
    const sent = call(routes, 'POST /approve-distribute', {}, { candidateUuid: MAC_M2, documents: [], noticeRecipients: null, introductionId: id }).body as { failed: boolean; machines: Array<{ name: string; state: string; cause?: string }>; retry: string; text: { err: string } };
    expect(sent.failed).toBe(true);
    expect(sent.machines.find((m) => m.name === 'mac-m2')).toMatchObject({ state: 'failed' });
    expect(sent.machines.find((m) => m.name === 'mac-m2')?.cause).toMatch(/no longer connected/);
    expect(sent.retry).toBe(`machine admin resend ${MAC_M2}`);
    expect(sent.text.err).toMatch(/the approval stands/);
    const retried = call(routes, 'POST /delivery-retry', {}, { uuid: MAC_M2 });
    expect(retried.status ?? 200).toBe(200);
    expect(retried.body).toMatchObject({ failed: false });
  });

  it('introduction-approve-not-connected: the first approval is refused (the machine is gone: NOT approved, imported harmlessly), the status says it is not connected, it comes back later and the next approval goes through', async () => {
    const clock = { now: CLOCK_START };
    const routes = make('introduction-approve-not-connected', clock);
    const [row] = await candidates(routes);
    const id = (row as { id: string }).id;
    const refused = call(routes, APPROVE(id), { id }, await approvalBody(routes));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ kind: 'not-connected' });
    expect((refused.body as { error: string }).error).toMatch(/NOT approved/);
    expect((refused.body as { error: string }).error).toMatch(/machine join --via/);
    expect(status(routes)).toMatchObject({ open: true, candidate: { connected: false, status: 'pending' } });
    clock.now += 9;
    expect(status(routes)).toMatchObject({ open: true, candidate: { connected: true } });
    expect(call(routes, APPROVE(id), { id }, await approvalBody(routes)).status ?? 200).toBe(200);
    expect(status(routes)).toMatchObject({ open: false, closedBecause: 'decided' });
  });

  it('the new seeds start with a window open and the machine connected, and show no PIN', () => {
    for (const name of ['introduction-approve-delivered', 'introduction-approve-delivery-failed', 'introduction-approve-not-connected'] as const) {
      const body = status(make(name));
      expect(body, name).toMatchObject({ open: true, candidate: { name: 'mac-m2', connected: true, status: 'pending' } });
      expect(JSON.stringify(body)).not.toMatch(/\b\d{4}\b(?!\d)/);
    }
  });
});
