import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { harness, HEADER, type Harness } from './pageRoutes.testUtil.js';
import { CALLER, NOW, policyOf, rawView, SET_ID, setView, TARGET } from './setSeed.testUtil.js';

// The routes behind the card of a set on the Requests page (allow-set-request.md, slice 3): the sets ride the two reads the page already makes (`GET /requests` for this machine,
// `POST /requests/remote` for a peer), and ONE new route resolves them: `POST /allow-sets/resolve` (mark entries declined, or deny the set). It is restricting only: no signature, no
// passphrase, never a policy. Sensitive (the app-core PIN) with the module header, like the Deny of a held request.

const SELF = '22222222-2222-4222-8222-222222222222';
const PEER = TARGET;
let h: Harness;
beforeEach(() => {
  h = harness('app-module-machine-sets-');
});
afterEach(async () => {
  await h.close();
});

const requestsAnswer = (): unknown => ({
  initialized: true,
  ok: true,
  self: { uuid: SELF, name: 'midgard2' },
  policyMode: 'admin',
  adminKeyHere: true,
  logPresent: true,
  now: Math.floor(Date.now() / 1000),
  summary: { waiting: [], pending: [], pendingTotal: 0, history: [], historyTotal: 0, allowedNow: 0, skipped: 0, chain: { ok: true } },
  problems: [],
  notices: [],
  expiredNotices: [],
});

const tick = (n: number) => ({ ...setView([{ id: 'a', shell: 'sh', text: `flow ${n}`, times: 3 }]), id: `0a4e28ba-2fa1-4d3b-a3f4-01234567890${n}` });

describe('GET /requests carries the sets that wait on this machine', () => {
  it('adds the rows of the sets, counts them in the tab figure, and reads them through the daemon (allowSetLocal, allowContext)', async () => {
    const view = setView([{ id: 'flow-status', shell: 'sh', text: 'flow status', times: 3 }, { id: 'flow-list', shell: 'sh', text: 'flow list', times: 3 }]);
    const seen = await h.startDaemon({
      requests: requestsAnswer(),
      allowSetLocal: { ok: true, op: 'open', sets: [rawView(view)], total: 1 },
      allowContext: { ok: true, current: { body: policyOf([{ shell: 'sh', command: 'flow status' }]), signature: 's' } },
    });
    const out = await h.call('GET /requests', {});
    expect(out.status).toBe(200);
    expect(out.body.sets).toHaveLength(1);
    expect(out.body.sets[0]).toMatchObject({ id: view.id, name: 'task remote', machine: { uuid: SELF, name: 'midgard2' } });
    expect(out.body.sets[0].entries.map((e: { status: string }) => e.status)).toEqual(['already-allowed', 'new']);
    expect(out.body.setsError).toBe('');
    // A set waits for the owner like a held request: the tab figure counts it.
    expect(out.body.count).toBe(1);
    expect(seen.map((s) => s.command)).toEqual(['requests', 'allowSetLocal', 'allowContext']);
    expect(seen[2]?.body).toEqual({ machine: SELF });
  });

  it('a daemon that does not know allow sets does not hide the page: the requests are there and setsError says what to update', async () => {
    await h.startDaemon({ requests: requestsAnswer() });
    const out = await h.call('GET /requests', {});
    expect(out.status).toBe(200);
    expect(out.body.sets).toEqual([]);
    expect(out.body.setsError).toMatch(/machine cli update/);
  });

  it('a page with no set answers an empty list and an empty setsError', async () => {
    await h.startDaemon({ requests: requestsAnswer(), allowSetLocal: { ok: true, op: 'open', sets: [], total: 0 } });
    const out = await h.call('GET /requests', {});
    expect(out.body.sets).toEqual([]);
    expect(out.body.setsError).toBe('');
  });
});

describe('POST /requests/remote carries the sets that wait on the peer', () => {
  const signed = { body: { v: 1, id: 'x', nonce: 'n', source: SELF, target: PEER, limit: 100, issuedAt: NOW, expiresAt: NOW + 30 }, signature: 'sig' };
  const peerAnswer = (sets: unknown[], over: Record<string, unknown> = {}) => ({
    ok: true,
    answer: { type: 'requests-list', id: 'x', machine: { uuid: PEER, name: 'thinkcentre' }, policyMode: 'admin', now: NOW, chain: { ok: true }, pendingTotal: 0, allowedNow: 0, truncated: false, waiting: [], pending: [], sets, ...over },
  });

  it('rows with statuses against the policy this machine signed for the peer; the time left follows the clock of the peer', async () => {
    const view = setView([{ id: 'a', shell: 'sh', text: 'flow status', times: 3 }, { id: 'b', shell: 'sh', text: 'flow list', for: '1d' }]);
    const seen = await h.startDaemon({ remoteRequests: peerAnswer([view]), allowContext: { ok: true, current: { body: policyOf([{ shell: 'sh', command: 'flow list' }]), signature: 's' } } });
    const out = await h.call('POST /requests/remote', { headers: HEADER, body: { machine: 'thinkcentre', request: signed } });
    expect(out.status).toBe(200);
    expect(out.body.sets).toHaveLength(1);
    expect(out.body.sets[0]).toMatchObject({ id: view.id, machine: { uuid: PEER, name: 'thinkcentre' }, secondsLeft: 3600, peer: CALLER });
    expect(out.body.sets[0].entries.map((e: { status: string }) => e.status)).toEqual(['new', 'already-allowed']);
    expect(seen.map((s) => s.command)).toEqual(['remoteRequests', 'allowContext']);
    expect(seen[1]?.body).toEqual({ machine: PEER });
  });

  it('a peer answer without sets does not ask the policy at all', async () => {
    const seen = await h.startDaemon({ remoteRequests: peerAnswer([]) });
    const out = await h.call('POST /requests/remote', { headers: HEADER, body: { machine: 'thinkcentre', request: signed } });
    expect(out.body.sets).toEqual([]);
    expect(seen.map((s) => s.command)).toEqual(['remoteRequests']);
  });

  it('carries the peer setsError and the number of sets it could not show', async () => {
    await h.startDaemon({ remoteRequests: peerAnswer([], { setsError: 'allow-sets.json is damaged: delete it' }) });
    const out = await h.call('POST /requests/remote', { headers: HEADER, body: { machine: 'thinkcentre', request: signed } });
    expect(out.body.setsError).toContain('thinkcentre cannot read its allow sets');
    expect(out.body.setsError).toContain('allow-sets.json is damaged: delete it');
  });

  it('when the policy of the peer cannot be read the sets are still listed, with a note that the statuses assume nothing is allowed', async () => {
    await h.startDaemon({ remoteRequests: peerAnswer([setView([{ id: 'a', shell: 'sh', text: 'flow status', times: 3 }])]), allowContext: { ok: false, reason: 'policy-record-invalid', message: 'policies/thinkcentre.json is not signed by the pinned key' } });
    const out = await h.call('POST /requests/remote', { headers: HEADER, body: { machine: 'thinkcentre', request: signed } });
    expect(out.status).toBe(200);
    expect(out.body.sets[0].statusNote).toContain('not signed by the pinned key');
  });
});

describe('POST /allow-sets/resolve', () => {
  it('is sensitive (the PIN of app-core) and refuses a call without the header of the module', async () => {
    await h.startDaemon({ allowSetLocal: { ok: true, op: 'resolve', ack: { type: 'allow-set-resolve-ack', id: SET_ID, name: 'task remote', state: 'open', declined: [2] } } });
    expect(h.routes().get('POST /allow-sets/resolve')?.options).toEqual({ effect: 'sensitive' });
    const out = await h.call('POST /allow-sets/resolve', { body: { id: SET_ID, declined: [2] } });
    expect(out.status).toBe(403);
  });

  it('this machine: declined entries go to allowSetLocal and the answer says what was resolved', async () => {
    const seen = await h.startDaemon({ allowSetLocal: { ok: true, op: 'resolve', ack: { type: 'allow-set-resolve-ack', id: SET_ID, name: 'task remote', state: 'partial', declined: [2, 3] } } });
    const out = await h.call('POST /allow-sets/resolve', { headers: HEADER, body: { id: SET_ID, declined: [2, 3] } });
    expect(out.status).toBe(200);
    expect(seen).toEqual([{ command: 'allowSetLocal', body: { op: 'resolve', id: SET_ID, declined: [2, 3] } }]);
    expect(out.body).toMatchObject({ ok: true, id: SET_ID, name: 'task remote', state: 'partial', declined: [2, 3] });
  });

  it('another machine: a Deny with a reason goes to allowSetResolveRemote with the peer and nothing else', async () => {
    const seen = await h.startDaemon({ allowSetResolveRemote: { ok: true, ack: { type: 'allow-set-resolve-ack', id: SET_ID, name: 'task remote', state: 'denied', declined: [] } } });
    const out = await h.call('POST /allow-sets/resolve', { headers: HEADER, body: { id: SET_ID, machine: 'thinkcentre', deny: true, reason: 'not this tool' } });
    expect(out.status).toBe(200);
    expect(seen).toEqual([{ command: 'allowSetResolveRemote', body: { peer: 'thinkcentre', id: SET_ID, deny: true, reason: 'not this tool' } }]);
    expect(out.body).toMatchObject({ ok: true, state: 'denied' });
  });

  it('a local Deny that could not write the end line says so (the set is denied, the warning stays visible)', async () => {
    await h.startDaemon({ allowSetLocal: { ok: true, op: 'resolve', ack: { type: 'allow-set-resolve-ack', id: SET_ID, name: 'task remote', state: 'denied', declined: [] }, auditWarning: 'the line that records its end could not be written' } });
    const out = await h.call('POST /allow-sets/resolve', { headers: HEADER, body: { id: SET_ID, deny: true } });
    expect(out.body.auditWarning).toContain('could not be written');
  });

  it.each([
    ['no body', undefined],
    ['an unknown field (a policy never travels here)', { id: SET_ID, deny: true, policy: {} }],
    ['neither deny nor declined', { id: SET_ID }],
    ['both deny and declined', { id: SET_ID, deny: true, declined: [1] }],
    ['declined entries that are not numbers', { id: SET_ID, declined: ['1'] }],
    ['an entry number of 0', { id: SET_ID, declined: [0] }],
    ['more than 50 entries', { id: SET_ID, declined: Array.from({ length: 51 }, (_, i) => i + 1) }],
    ['a reason without deny', { id: SET_ID, declined: [1], reason: 'x' }],
    ['a reason with a line break', { id: SET_ID, deny: true, reason: 'a\nb' }],
    ['an id that is not a set id', { id: 'x', deny: true }],
    ['a machine that is not text', { id: SET_ID, deny: true, machine: 5 }],
  ])('refuses %s with a 400 that names what is expected, and calls no daemon command', async (_name, body) => {
    const seen = await h.startDaemon({ allowSetLocal: { ok: true }, allowSetResolveRemote: { ok: true } });
    const out = await h.call('POST /allow-sets/resolve', { headers: HEADER, body });
    expect(out.status).toBe(400);
    expect(out.body.error.length).toBeGreaterThan(30);
    expect(seen).toEqual([]);
  });

  it.each([
    ['unknown-set', 404],
    ['set-closed', 409],
    ['ambiguous', 400],
    ['bad-entry', 400],
    ['not-a-recipient', 403],
    ['recipients-unreadable', 409],
    ['unknown-peer', 404],
    ['peer-too-old', 502],
    ['unreachable', 502],
    ['no-answer', 504],
    ['audit-unavailable', 503],
  ])('maps the refusal "%s" to %i and keeps the sentence of the machine that refused', async (reason, status) => {
    await h.startDaemon({ allowSetResolveRemote: { ok: false, reason, message: `because ${reason}: do the fix` } });
    const out = await h.call('POST /allow-sets/resolve', { headers: HEADER, body: { id: SET_ID, machine: 'thinkcentre', deny: true } });
    expect(out.status).toBe(status);
    expect(out.body.kind).toBe(reason);
    expect(out.body.error).toBe(`because ${reason}: do the fix`);
  });

  it('a daemon older than this command says to update it, never a silent success', async () => {
    await h.startDaemon({});
    const out = await h.call('POST /allow-sets/resolve', { headers: HEADER, body: { id: SET_ID, machine: 'thinkcentre', deny: true } });
    expect(out.status).toBe(502);
    expect(out.body.error).toMatch(/machine cli update/);
  });

  it('the rows of two sets do not mix: a tick helper builds distinct ids', () => {
    expect(tick(1).id).not.toBe(tick(2).id);
  });
});
