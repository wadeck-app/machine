import { generateSigningKeyPair, newCandidacyRandom } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { harness, HEADER, type Harness } from './pageRoutes.testUtil.js';

// Approve (or reject) from the page the machine that joined through the acceptance window of this machine (relay-free.md section 3.1 steps 5 and 6, section 10; decision D-add-machine-approve).
// The window lives in the daemon: these routes carry the daemon commands introductionCandidacies / importCandidate / introductionDecide. The page signed and sealed the approval in the browser; no
// route here signs or sees a passphrase. Approving widens rights (hard rule 4): it needs the registration signed by the admin key (the daemon verifies it against the pinned key) that is
// about THIS candidate (uuid, random and key of the machine the daemon lists now), and it is `sensitive` (the app-core PIN) plus the module header.

const CANDIDATE_UUID = '0b8a7a52-7f0d-4f0e-8a56-2f0d3a1c9e11';
const ADMIN_UUID = '11111111-1111-4111-8111-111111111111';
const APPROVE = 'POST /introduction/candidates/:id/approve';
const REJECT = 'POST /introduction/candidates/:id/reject';
const LIST = 'GET /introduction/candidates';
const ID = 'Zm9vYmFyYmF6cXV4MTIzNA';

let h: Harness;
beforeEach(() => {
  h = harness('app-module-machine-intro-candidates-');
});
afterEach(async () => {
  await h.close();
});

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

const listed = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: ID,
  name: 'mac-m2',
  hostname: 'mac-m2.local',
  observedIp: '192.168.1.30:50412',
  identityPublicKey: generateSigningKeyPair().publicKey,
  random: newCandidacyRandom(),
  uuid: CANDIDATE_UUID,
  createdAt: nowSeconds() - 20,
  expiresAt: nowSeconds() + 800,
  status: 'pending',
  source: 'introduction',
  ...over,
});

const approvalFor = (candidate: Record<string, unknown>): { v: 2; random: string; sealed: string } => ({ v: 2, random: candidate['random'] as string, sealed: 'c2VhbGVkLWFwcHJvdmFs' });
const importFor = (candidate: Record<string, unknown>, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  registration: { body: { uuid: candidate['uuid'], name: candidate['name'], identityPublicKey: candidate['identityPublicKey'] }, signature: 'sig' },
  sealedPairSecret: 'c2VhbGVk',
  adminUuid: ADMIN_UUID,
  candidateUuid: candidate['uuid'],
  random: candidate['random'],
  ...over,
});
const IMPORTED = { ok: true, candidate: { uuid: CANDIDATE_UUID, name: 'mac-m2' }, serial: 1, warnings: [] };
const DECIDED = { ok: true };
const withCandidate = (candidate: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ introductionCandidacies: { ok: true, candidacies: [candidate] }, importCandidate: IMPORTED, introductionDecide: DECIDED, ...extra });

describe('GET /introduction/candidates', () => {
  it('is a plain read route (public values only, like GET /introduction)', () => {
    expect(h.routes().get(LIST)).toBeDefined();
    expect(h.routes().get(LIST)?.options).toBeUndefined();
  });

  it('lists the machine that joined with what the page needs to compute its security code (key and random as received, the recomputed candidacy code), and no secret', async () => {
    const candidate = listed();
    await h.startDaemon(withCandidate(candidate));
    const out = await h.call(LIST, {});
    expect(out.status).toBe(200);
    expect(out.body.count).toBe(1);
    expect(out.body.candidates[0]).toMatchObject({
      id: ID,
      name: 'mac-m2',
      hostname: 'mac-m2.local',
      observedIp: '192.168.1.30:50412',
      uuid: CANDIDATE_UUID,
      identityPublicKey: candidate['identityPublicKey'],
      random: candidate['random'],
      rebind: false,
      problems: [],
      canApprove: true,
      source: 'introduction',
    });
    expect(out.body.candidates[0].code).toMatch(/^[A-Z0-9-]+$/);
    // property NAMES only: the values hold random base64 that can contain "pin" by chance (flaky in CI run 413)
    const names: string[] = [];
    JSON.stringify(out.body, (name, value) => { names.push(name); return value; });
    expect(names.join(' ')).not.toMatch(/pin|passphrase|secret/i);
  });

  it('an empty window lists nothing', async () => {
    await h.startDaemon({ introductionCandidacies: { ok: true, candidacies: [] } });
    const out = await h.call(LIST, {});
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ candidates: [], count: 0 });
  });

  it('a candidate with a problem is listed with the problem in words and cannot be approved (it can be rejected)', async () => {
    await h.startDaemon(withCandidate(listed({ uuid: undefined })));
    const out = await h.call(LIST, {});
    expect(out.body.candidates[0].canApprove).toBe(false);
    expect(out.body.candidates[0].problems.join(' ')).toMatch(/uuid/);
    // The words are about the new machine, not about a relay that is not involved.
    expect(out.body.candidates[0].problems.join(' ')).not.toMatch(/the relay|--resume/);
  });

  it('an expired candidate cannot be approved', async () => {
    await h.startDaemon(withCandidate(listed({ expiresAt: nowSeconds() - 5 })));
    const out = await h.call(LIST, {});
    expect(out.body.candidates[0].canApprove).toBe(false);
  });

  it('a daemon that cannot hold a window says so with the fix (409), never an empty list', async () => {
    await h.startDaemon({ introductionCandidacies: { ok: false, reason: 'no-daemon', message: 'the introduction window lives in the memory of the daemon: start it' } });
    const out = await h.call(LIST, {});
    expect(out.status).toBe(409);
    expect(out.body.error).toMatch(/start it/);
  });

  it('no daemon at all: 503 daemon_unreachable', async () => {
    const out = await h.call(LIST, {});
    expect(out.status).toBe(503);
    expect(out.body.kind).toBe('daemon_unreachable');
  });

  it('an older daemon that does not know the command: 502 that names the update', async () => {
    await h.startDaemon({});
    const out = await h.call(LIST, {});
    expect(out.status).toBe(502);
    expect(out.body.error).toMatch(/machine cli update/);
  });
});

describe('POST /introduction/candidates/:id/approve: gates and body', () => {
  it('is a sensitive route (the app-core PIN)', () => {
    expect(h.routes().get(APPROVE)?.options).toEqual({ effect: 'sensitive' });
  });

  it('without the module header: 403, the daemon is not asked', async () => {
    const candidate = listed();
    await h.startDaemon(withCandidate(candidate));
    const out = await h.call(APPROVE, { params: { id: ID }, body: { approval: approvalFor(candidate), adminImport: importFor(candidate) } });
    expect(out.status).toBe(403);
    expect(h.events).toEqual([]);
  });

  const bad = async (body: unknown, expected: RegExp, params: Record<string, string> = { id: ID }): Promise<void> => {
    const candidate = listed();
    await h.startDaemon(withCandidate(candidate));
    const out = await h.call(APPROVE, { headers: HEADER, params, body });
    expect(out.status).toBe(400);
    expect(out.body.kind).toBe('bad_request');
    expect(out.body.error).toMatch(expected);
    expect(h.events).toEqual([]);
  };
  const good = listed();

  it('refuses a missing body, a missing field and any extra field (a passphrase cannot travel here)', async () => {
    await bad(undefined, /exactly/);
    await bad({ approval: approvalFor(good) }, /adminImport/);
    await bad({ adminImport: importFor(good) }, /approval/);
    await bad({ approval: approvalFor(good), adminImport: importFor(good), passphrase: 'x' }, /exactly/);
  });

  it('refuses an approval that is not { v: 2, random, sealed } and nothing else, or larger than 16 KiB', async () => {
    await bad({ approval: { ...approvalFor(good), extra: 1 }, adminImport: importFor(good) }, /approval/);
    await bad({ approval: { ...approvalFor(good), v: 1 }, adminImport: importFor(good) }, /version 2/);
    await bad({ approval: { v: 2, random: good['random'], sealed: '' }, adminImport: importFor(good) }, /approval/);
    await bad({ approval: { v: 2, random: good['random'], sealed: 'A'.repeat(16 * 1024) }, adminImport: importFor(good) }, /16 KiB/);
  });

  it('refuses a missing import (null or not an object): an approval of a machine this one does not yet trust always carries the registration signed by the admin key', async () => {
    await bad({ approval: approvalFor(good), adminImport: null }, /import/);
    await bad({ approval: approvalFor(good), adminImport: 'x' }, /adminImport/);
  });

  it('refuses an id that is not a plain token', async () => {
    await bad({ approval: approvalFor(good), adminImport: importFor(good) }, /id/, { id: '../x' });
  });
});

describe('POST /introduction/candidates/:id/approve: the flow', () => {
  const post = (candidate: Record<string, unknown>, body: Record<string, unknown> = { approval: approvalFor(candidate), adminImport: importFor(candidate) }, id = ID) => h.call(APPROVE, { headers: HEADER, params: { id }, body });

  it('lists the window again, makes this machine trust the candidate, THEN hands the sealed approval to the daemon; answers a message and no secret', async () => {
    const candidate = listed();
    const seen = await h.startDaemon(withCandidate(candidate));
    const approval = approvalFor(candidate);
    const out = await post(candidate, { approval, adminImport: importFor(candidate) });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, id: ID, imported: { uuid: CANDIDATE_UUID, name: 'mac-m2' } });
    expect(out.body.message).toMatch(/approved/);
    expect(h.events).toEqual(['daemon-introductionCandidacies', 'daemon-importCandidate', 'daemon-introductionDecide']);
    expect(seen[1]?.body).toEqual(importFor(candidate));
    expect(seen[2]?.body).toEqual({ id: ID, approval });
    expect(JSON.stringify(out.body)).not.toContain('c2VhbGVk');
  });

  it('forwards to the daemon only the fields of the import, re-built here', async () => {
    const candidate = listed();
    const seen = await h.startDaemon(withCandidate(candidate));
    await post(candidate, { approval: approvalFor(candidate), adminImport: { ...importFor(candidate), extra: 'x' } });
    expect(Object.keys(seen[1]?.body as object).sort()).toEqual(['adminUuid', 'candidateUuid', 'random', 'registration', 'sealedPairSecret']);
  });

  it('404 when the window does not list that candidate (it left, or the window closed): nothing imported, nothing decided', async () => {
    const candidate = listed();
    await h.startDaemon(withCandidate(candidate));
    const out = await post(candidate, undefined, 'b3RoZXJvdGhlcm90aGVy');
    expect(out.status).toBe(404);
    expect(out.body.kind).toBe('not_found');
    expect(out.body.error).toMatch(/machine admin invite|open a new window/i);
    expect(h.events).toEqual(['daemon-introductionCandidacies']);
  });

  it('409 when the approval answers another candidacy than the one listed now (a random that differs): nothing imported, nothing decided', async () => {
    const candidate = listed();
    await h.startDaemon(withCandidate(candidate));
    const out = await post(candidate, { approval: { v: 2, random: newCandidacyRandom(), sealed: 'c2VhbGVk' }, adminImport: importFor(candidate) });
    expect(out.status).toBe(409);
    expect(out.body.kind).toBe('random_mismatch');
    expect(h.events).toEqual(['daemon-introductionCandidacies']);
  });

  it('409 when the registration is not for the machine of the window: another uuid, another random, another key, another name (a foreign-key approval)', async () => {
    const candidate = listed();
    await h.startDaemon(withCandidate(candidate));
    const approval = approvalFor(candidate);
    const wrongUuid = await post(candidate, { approval, adminImport: importFor(candidate, { candidateUuid: '33333333-3333-4333-8333-333333333333' }) });
    const wrongRandom = await post(candidate, { approval, adminImport: importFor(candidate, { random: newCandidacyRandom() }) });
    const foreignKey = await post(candidate, { approval, adminImport: importFor(candidate, { registration: { body: { uuid: CANDIDATE_UUID, name: 'mac-m2', identityPublicKey: generateSigningKeyPair().publicKey }, signature: 'sig' } }) });
    const foreignUuid = await post(candidate, { approval, adminImport: importFor(candidate, { registration: { body: { uuid: ADMIN_UUID, name: 'mac-m2', identityPublicKey: candidate['identityPublicKey'] }, signature: 'sig' } }) });
    const noBody = await post(candidate, { approval, adminImport: importFor(candidate, { registration: { signature: 'sig' } }) });
    for (const out of [wrongUuid, wrongRandom, foreignKey, foreignUuid, noBody]) {
      expect(out.status).toBe(409);
      expect(out.body.kind).toBe('import_mismatch');
    }
    expect(h.events.filter((e) => e !== 'daemon-introductionCandidacies')).toEqual([]);
  });

  it('409 when the candidate cannot be approved (a problem, or expired): nothing imported, nothing decided', async () => {
    const candidate = listed({ expiresAt: nowSeconds() - 5 });
    await h.startDaemon(withCandidate(candidate));
    const out = await post(candidate);
    expect(out.status).toBe(409);
    expect(out.body.kind).toBe('cannot_approve');
    expect(out.body.error).toMatch(/Reject/);
    expect(h.events).toEqual(['daemon-introductionCandidacies']);
  });

  it('when the daemon refuses the import (a registration the pinned admin key does not accept): its reason and sentence, the approval is not handed over', async () => {
    const candidate = listed();
    await h.startDaemon(withCandidate(candidate, { importCandidate: { ok: false, reason: 'bad-registration', message: 'this machine does not trust that registration: why. Nothing was imported' } }));
    const out = await post(candidate);
    expect(out.status).toBe(422);
    expect(out.body.kind).toBe('bad-registration');
    expect(out.body.error).toMatch(/does not trust that registration/);
    expect(h.events).not.toContain('daemon-introductionDecide');
  });

  it.each([
    ['not-connected', 409, /no longer connected/],
    ['no-window', 409, /window/],
    ['already-decided', 409, /already/],
    ['unknown', 404, /no candidate/],
  ])('when the daemon cannot hand the approval over (%s): %s, the sentence of the daemon, and the page is told the candidate was NOT approved and that the import is harmless', async (reason, status, words) => {
    const candidate = listed();
    await h.startDaemon(withCandidate(candidate, { introductionDecide: { ok: false, reason, message: `the daemon says: ${reason}: no longer connected, window, already, no candidate` } }));
    const out = await post(candidate);
    expect(out.status).toBe(status);
    expect(out.body.kind).toBe(reason);
    expect(out.body.error).toMatch(words);
    expect(out.body.error).toMatch(/NOT approved/);
    expect(out.body.error).toMatch(/already added to the peers of this machine/);
  });

  it('a window the daemon cannot hold (no-daemon on the list): 409 with the fix, nothing imported', async () => {
    const candidate = listed();
    await h.startDaemon({ introductionCandidacies: { ok: false, reason: 'no-daemon', message: 'start the daemon' } });
    const out = await post(candidate);
    expect(out.status).toBe(409);
    expect(out.body.error).toMatch(/start the daemon/);
    expect(h.events).toEqual(['daemon-introductionCandidacies']);
  });
});

describe('POST /introduction/candidates/:id/reject', () => {
  it('is a sensitive route and needs the module header; without it the daemon is not asked', async () => {
    expect(h.routes().get(REJECT)?.options).toEqual({ effect: 'sensitive' });
    await h.startDaemon({ introductionDecide: DECIDED });
    const out = await h.call(REJECT, { params: { id: ID }, body: {} });
    expect(out.status).toBe(403);
    expect(h.events).toEqual([]);
  });

  it('tells the daemon to reject that candidate, nothing else (it can never approve), and words the message with the name the page sent', async () => {
    const seen = await h.startDaemon({ introductionDecide: DECIDED });
    const out = await h.call(REJECT, { headers: HEADER, params: { id: ID }, body: { name: 'mac-m2', approval: { v: 2 } } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, id: ID });
    expect(out.body.message).toBe('mac-m2 rejected: the candidate is told now, and the window is closed');
    expect(seen).toEqual([{ command: 'introductionDecide', body: { id: ID, reject: true } }]);
  });

  it('refuses an id that is not a plain token, before any call', async () => {
    await h.startDaemon({ introductionDecide: DECIDED });
    const out = await h.call(REJECT, { headers: HEADER, params: { id: '../x' }, body: {} });
    expect(out.status).toBe(400);
    expect(h.events).toEqual([]);
  });

  it('a refusal of the daemon keeps its reason and sentence', async () => {
    await h.startDaemon({ introductionDecide: { ok: false, reason: 'already-decided', message: 'this candidate was already answered' } });
    const out = await h.call(REJECT, { headers: HEADER, params: { id: ID }, body: {} });
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ kind: 'already-decided', error: 'this candidate was already answered' });
  });
});

describe('POST /approve-distribute with an introductionId', () => {
  const documents = [{ body: { id: 'a', to: CANDIDATE_UUID }, signature: 's' }];
  const body = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ candidateUuid: CANDIDATE_UUID, documents, noticeRecipients: null, ...extra });
  const REPORT = { ok: true, subject: { uuid: CANDIDATE_UUID, name: 'mac-m2' }, failed: false, report: {}, text: { out: '', err: '' }, machines: [], retry: 'machine admin distribute x' };

  it('passes the id of the introduction candidate to the daemon, which delivers the documents of the new machine over its session', async () => {
    const seen = await h.startDaemon({ approveDistribute: REPORT });
    const out = await h.call('POST /approve-distribute', { headers: HEADER, body: body({ introductionId: ID }) });
    expect(out.status).toBe(200);
    expect(seen[0]?.body).toEqual({ candidateUuid: CANDIDATE_UUID, documents, noticeRecipients: null, introductionId: ID });
  });

  it('without it the body is what it was (three fields), and any other extra field is still refused', async () => {
    const seen = await h.startDaemon({ approveDistribute: REPORT });
    expect((await h.call('POST /approve-distribute', { headers: HEADER, body: body() })).status).toBe(200);
    expect(seen[0]?.body).toEqual(body());
    const extra = await h.call('POST /approve-distribute', { headers: HEADER, body: body({ passphrase: 'x' }) });
    expect(extra.status).toBe(400);
    expect(h.events).toEqual(['daemon-approveDistribute']);
  });

  it('refuses an introductionId that is not a plain token, before any call', async () => {
    await h.startDaemon({ approveDistribute: REPORT });
    for (const introductionId of ['../x', '', 5, 'a'.repeat(129)]) {
      const out = await h.call('POST /approve-distribute', { headers: HEADER, body: body({ introductionId }) });
      expect(out.status).toBe(400);
      expect(out.body.error).toMatch(/introductionId/);
    }
    expect(h.events).toEqual([]);
  });
});
