import { offlineKindOf, parseDeliveryFailure } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { allowedRoutes } from '../../commons/machinesAllowedMock.js';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { allowedSeed, REQUESTS_SEED_NAMES, requestsSeed } from '../../commons/machinesRequestsSeeds.js';

// The Requests scenarios answer what the real routes answer (the shapes the page parses: remoteRequestsPage, requestsPage, AllowContext, AllowResult).

const P = '/api/modules/machine';
const MAC = '33333333-3333-4333-8333-333333333333';
const THINK = '22222222-2222-4222-8222-222222222222';
const START = 1_800_000_000_000;

function call(routes: ReturnType<typeof requestsRoutes>, route: string, input: { params?: Record<string, string>; body?: unknown } = {}) {
  const handler = routes[route.replace(' ', ` ${P}`)];
  if (handler === undefined) {
    throw new Error(`no route ${route}`);
  }
  return handler({ params: input.params ?? {}, body: input.body }) as { status?: number; body: any };
}
const make = (name: (typeof REQUESTS_SEED_NAMES)[number], now = { ms: START }) => ({ now, routes: requestsRoutes(requestsSeed(name, START), () => now.ms) });

describe('allowed scenarios (MACH-174 D3)', () => {
  const allowedCall = (name: Parameters<typeof allowedSeed>[0], route: string, input: { params?: Record<string, string>; body?: unknown } = {}) => {
    const handler = allowedRoutes(allowedSeed(name, START), () => START)[route.replace(' ', ` ${P}`)];
    if (handler === undefined) {
      throw new Error(`no route ${route}`);
    }
    return handler({ params: input.params ?? {}, body: input.body }) as { status?: number; body: any };
  };

  it('GET /allowed lists the copy held for thinkcentre (version 4, two entries it can edit) and nothing for the others', () => {
    const { body } = allowedCall('allowed-read-fresh', 'GET /allowed');
    const think = body.machines.find((m: { name: string }) => m.name === 'thinkcentre');
    expect(think).toMatchObject({ version: 4, canEdit: true, source: 'signed-here' });
    expect(think.entries.map((e: { text: string }) => e.text)).toEqual(['hostname', 'uptime']);
    expect(body.machines.find((m: { name: string }) => m.name === 'mac-m2').entries).toEqual([]);
  });

  it('the Allow context carries the SAME copy (version 4), so the edit prepared on it matches the version the page shows', () => {
    const { body } = allowedCall('allowed-read-fresh', 'GET /allow/:machine', { params: { machine: THINK } });
    expect(body.current.body.version).toBe(4);
  });

  it('the read of thinkcentre follows the scenario: fresh, unreachable, old build', () => {
    const read = (name: Parameters<typeof allowedSeed>[0]) => allowedCall(name, 'POST /policy-read', { body: { machine: THINK, request: { body: {}, signature: 'x' } } }).body;
    expect(read('allowed-read-fresh')).toMatchObject({ read: true, version: 4 });
    expect(read('allowed-read-unreachable')).toMatchObject({ read: false, reason: 'unreachable', copy: { version: 4 } });
    expect(read('allowed-read-old-build')).toMatchObject({ read: false, reason: 'peer-too-old', copy: { version: 4 } });
  });
});

describe('requests scenarios', () => {
  it('GET /requests: this machine with its own held and refused requests, remote and allow available', () => {
    const { routes } = make('requests-two-peers');
    const { body } = call(routes, 'GET /requests');
    expect(body).toMatchObject({ machine: { name: 'midgard2' }, remote: { available: true }, allow: { available: true }, count: 4 });
    expect(body.waiting.map((w: { command: string }) => w.command)).toEqual(['uname -a', 'systemctl status nginx', 'queue push remote.probe2 --stdin --cli-foreground']);
  });

  it('GET /requests: one held request carries the stdin the caller declared (json, 64 KiB: a broad declaration), the others none (user feedback 2026-12-06)', () => {
    const { routes } = make('requests-two-peers');
    const { body } = call(routes, 'GET /requests');
    const withDecl = body.waiting.filter((w: { inputDecl?: unknown }) => w.inputDecl !== undefined);
    expect(withDecl).toHaveLength(1);
    expect(withDecl[0].command).toBe('queue push remote.probe2 --stdin --cli-foreground');
    expect(withDecl[0].inputDecl).toEqual({ format: 'json', maxBytes: 65536, chars: ['letters', 'digits', 'space', 'json'] });
  });

  it('POST /requests/remote lists the held requests of a peer, the countdown follows the clock, and Deny removes one', () => {
    const { routes, now } = make('requests-two-peers');
    const first = call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body;
    expect(first.waiting.map((w: { command: string }) => w.command)).toEqual(['journalctl -n 50', 'systemctl status nginx']);
    now.ms += 100_000;
    expect(call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body.waiting[0].secondsLeft).toBe(200);
    expect(call(routes, 'POST /deny', { body: { id: 'req-think-02', machine: THINK } }).status).toBe(200);
    expect(call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body.waiting.map((w: { id: string }) => w.id)).toEqual(['req-think-01']);
  });

  it('an unreachable peer and a peer that is too old answer a refusal that names the cause and the fix', () => {
    const unreachable = call(make('requests-peer-unreachable').routes, 'POST /requests/remote', { body: { machine: MAC } });
    expect(unreachable.status).toBe(502);
    expect(unreachable.body.message).toMatch(/^cannot reach mac-m2: cannot connect to "mac-m2".*machine peer connect mac-m2 --show$/);
    expect(unreachable.body.message.length).toBeLessThan(200);
    const old = call(make('requests-peer-too-old').routes, 'POST /requests/remote', { body: { machine: MAC } });
    expect(old.status).toBe(502);
    expect(old.body.message).toMatch(/too old.*machine cli update/);
  });

  // D-requests-peek: the page pulls with the unsigned peek while the key is locked; the scenarios answer it as they answer the signed list (same rows, same causes).
  it('POST /requests/peek answers the same rows as /requests/remote, with no signature in the body', () => {
    const { routes } = make('requests-two-peers');
    const peek = call(routes, 'POST /requests/peek', { body: { machine: THINK, limit: 50 } }).body;
    expect(peek.waiting.map((w: { command: string }) => w.command)).toEqual(['journalctl -n 50', 'systemctl status nginx']);
    expect(call(routes, 'POST /requests/peek', { body: { machine: 'nobody' } }).status).toBe(404);
  });

  it('POST /requests/peek on an unreachable peer and on a peer too old for the frame names the cause and the fix', () => {
    const unreachable = call(make('requests-peer-unreachable').routes, 'POST /requests/peek', { body: { machine: MAC } });
    expect(unreachable.status).toBe(502);
    expect(unreachable.body.message).toMatch(/^cannot reach mac-m2/);
    const old = call(make('requests-peer-too-old').routes, 'POST /requests/peek', { body: { machine: MAC } });
    expect(old.status).toBe(502);
    expect(old.body.message).toMatch(/does not know the requests-peek message.*machine cli update/);
  });

  it('a truncated peer answers 100 groups of 130 and says so', () => {
    const { body } = call(make('requests-truncated').routes, 'POST /requests/remote', { body: { machine: MAC } });
    expect(body.pending).toHaveLength(100);
    expect(body.pendingTotal).toBe(130);
    expect(body.notes).toEqual(['Showing 100 of 130 pending requests (the newest).']);
  });

  it('Deny of another machine is refused with the fix in the scenario that says so, and works for this machine', () => {
    const { routes } = make('requests-deny-refused');
    const refused = call(routes, 'POST /deny', { body: { id: 'req-mac-01', machine: MAC } });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/notice recipients.*machine admin notify-to/);
    expect(call(routes, 'POST /deny', { body: { id: 'req-self-01' } }).status).toBe(200);
  });

  it('Allow: the context names the peer and its identity key (the policy is sealed to it), and the signed policy releases the request it allows', () => {
    const { routes } = make('requests-two-peers');
    const ctx = call(routes, `GET /allow/:machine`, { params: { machine: MAC } }).body;
    expect(ctx).toMatchObject({ ok: true, toSelf: false, delivery: 'inbox', target: { name: 'mac-m2' }, current: null, noticeRecipients: { current: null } });
    expect(typeof ctx.target.identityPublicKey).toBe('string');
    const answer = call(routes, 'POST /allow', { body: { policy: { body: { target: MAC, defaults: [{ shell: 'sh', command: 'queue --version' }] }, signature: 'x' } } });
    expect(answer.body).toMatchObject({ ok: true, version: 1, delivery: 'direct' });
    expect(call(routes, 'POST /requests/remote', { body: { machine: MAC } }).body.waiting).toEqual([]);
  });

  it('Allow to a machine that cannot be reached (no relay): the answer is OFFLINE (signed and recorded, not delivered), the machine named with the exact command, never a direct delivery', () => {
    const { routes } = make('requests-peer-unreachable');
    const answer = call(routes, 'POST /allow', { body: { policy: { body: { target: MAC, defaults: [{ shell: 'sh', command: 'queue --version' }] }, signature: 'x' } } });
    expect(answer.status ?? 200).toBe(200);
    expect(answer.body).toMatchObject({ ok: true, version: 1, delivery: 'offline', target: { name: 'mac-m2' }, fallback: { code: 'unreachable' } });
    expect(answer.body.deliveryText).toEqual({ tone: 'warning', text: expect.stringMatching(/^Signed and recorded here \(version 1\), not delivered yet: mac-m2 cannot be reached \(.+\)\. It gets the policy when you press Retry delivery, or run `machine admin resend --policy .+\.json`, while it is online$/) });
    // Nothing was installed there: no held request of mac-m2 was released.
    expect(call(routes, 'POST /requests/remote', { body: { machine: MAC } }).status).toBe(502);
  });

  // T2 / T11 (allow-flow-ux.md): the delivery failures the page must show IN the row. The mock cannot import machine-core (browser-safe), so its sentences are literals: this reads them back
  // with the REAL parser, so a reworded sentence of the daemon (machine-core deliveryFailureSentence) breaks here, never silently on the page.
  describe('an Allow whose delivery FAILS (T2): the sentences are the ones of the daemon table', () => {
    const allow = (routes: ReturnType<typeof requestsRoutes>) => call(routes, 'POST /allow', { body: { policy: { body: { target: THINK, version: 5, baseVersion: 4, defaults: [{ shell: 'sh', command: 'journalctl -n 50' }] }, signature: 'x' } } });

    it('requests-allow-stale-base: 409 stale-base, both versions in the sentence, nothing released', () => {
      const { routes } = make('requests-allow-stale-base');
      const out = allow(routes);
      expect(out.status).toBe(409);
      expect(out.body.kind).toBe('stale-base');
      expect(parseDeliveryFailure(out.body.message)).toMatchObject({ kind: 'stale-base', machine: 'thinkcentre', version: 5, remoteVersion: 7, action: { kind: 'allow-again' } });
      expect(call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body.waiting.map((w: { command: string }) => w.command)).toContain('journalctl -n 50');
      // The second Allow (the page reads the target again first) is accepted: the way out the row offers works.
      expect(allow(routes).body).toMatchObject({ ok: true, delivery: 'direct' });
    });

    it('requests-allow-install-refused: 409 delivery-refused with the reason and the command that reads what the target holds', () => {
      const { routes } = make('requests-allow-install-refused');
      const out = allow(routes);
      expect(out.status).toBe(409);
      expect(out.body.kind).toBe('delivery-refused');
      expect(parseDeliveryFailure(out.body.message)).toMatchObject({ kind: 'refused', machine: 'thinkcentre', version: 5, command: 'machine admin policy refresh thinkcentre', action: { kind: 'copy-command' } });
    });

    it('requests-allow-asleep: an offline result whose cause is a wake attempt (asleep), Retry delivery works: still asleep, then delivered', () => {
      const { routes } = make('requests-allow-asleep');
      const out = allow(routes);
      expect(out.body).toMatchObject({ ok: true, delivery: 'offline' });
      expect(offlineKindOf(out.body.fallback.cause)).toBe('asleep');
      const retry = () => call(routes, 'POST /delivery-retry', { body: { uuid: THINK } });
      expect(retry().body.stillOffline).toBeDefined();
      expect(retry().body.machines).toMatchObject([{ state: 'delivered' }]);
    });

    it('the plain offline scenario stays offline, not asleep', () => {
      const { routes } = make('requests-allow-offline');
      expect(offlineKindOf(allow(routes).body.fallback.cause)).toBe('offline');
    });
  });

  describe('an Allow to a machine that went offline, then Retry delivery (#279)', () => {
    const allow = (routes: ReturnType<typeof requestsRoutes>) => call(routes, 'POST /allow', { body: { policy: { body: { target: THINK, defaults: [{ shell: 'sh', command: 'journalctl -n 50' }] }, signature: 'x' } } });
    const retry = (routes: ReturnType<typeof requestsRoutes>, uuid = THINK) => call(routes, 'POST /delivery-retry', { body: { uuid } });

    it('the machine is still listed (its held requests), the Allow answers OFFLINE and the daemon retains the policy', () => {
      const { routes } = make('requests-allow-offline');
      expect(call(routes, 'POST /requests/remote', { body: { machine: THINK } }).status ?? 200).toBe(200);
      expect(allow(routes).body).toMatchObject({ ok: true, delivery: 'offline', target: { uuid: THINK, name: 'thinkcentre' }, fallback: { code: 'unreachable' } });
      // Nothing was released by an undelivered policy.
      expect(call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body.waiting.map((w: { command: string }) => w.command)).toContain('journalctl -n 50');
    });

    it('two retries find the machine still offline (stillOffline, its reason says so, retained) and the third delivers it', () => {
      const { routes } = make('requests-allow-offline');
      allow(routes);
      for (let i = 0; i < 2; i += 1) {
        const out = retry(routes);
        expect(out.status ?? 200).toBe(200);
        expect(out.body).toMatchObject({ ok: true, failed: false, stillOffline: [{ uuid: THINK, name: 'thinkcentre' }], machines: [{ uuid: THINK, state: 'offline', reason: 'still offline: signed and recorded here, not delivered yet' }] });
      }
      const done = retry(routes);
      expect(done.body.stillOffline).toBeUndefined();
      expect(done.body.machines).toMatchObject([{ uuid: THINK, state: 'delivered', code: 'direct' }]);
      // Delivered: nothing is retained any more.
      expect(retry(routes).status).toBe(409);
    });

    it('a retry with nothing retained (before any Allow, or after the daemon restarted) is a 409 nothing-retained that shows the CLI command', () => {
      const { routes } = make('requests-allow-offline');
      const none = retry(routes);
      expect(none.status).toBe(409);
      expect(none.body.kind).toBe('nothing-retained');
      expect(none.body.message).toMatch(/machine admin resend/);
    });

    it('requests-allow-offline-restarted: the Allow is offline but the daemon forgets the policy: the first retry is the 409', () => {
      const { routes } = make('requests-allow-offline-restarted');
      expect(allow(routes).body).toMatchObject({ delivery: 'offline' });
      const out = retry(routes);
      expect(out.status).toBe(409);
      expect(out.body.kind).toBe('nothing-retained');
    });

    it('refuses a body that is not exactly {uuid}', () => {
      const { routes } = make('requests-allow-offline');
      expect(call(routes, 'POST /delivery-retry', { body: { uuid: THINK, extra: 1 } }).status).toBe(400);
    });
  });

  // The unified table of the Requests page sorts on the time of each request and hides a refused one until it is asked again: the rows carry it.
  it('every refused row carries lastSeenAt (epoch seconds) of its own, and every set the age of its ask', () => {
    const { routes } = make('requests-two-peers');
    const own = call(routes, 'GET /requests').body;
    expect(own.pending[0].lastSeenAt).toBe(Math.floor(START / 1000) - 240);
    const peer = call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body;
    expect(peer.pending.every((p: { lastSeenAt: unknown }) => Number.isInteger(p.lastSeenAt))).toBe(true);
  });

  it('requests-only-refused: nothing waits anywhere, several commands were refused at different times (the table has Refused earlier rows only)', () => {
    const { routes } = make('requests-only-refused');
    const own = call(routes, 'GET /requests').body;
    expect(own.waiting).toEqual([]);
    expect(own.pending.length).toBeGreaterThanOrEqual(4);
    const times = own.pending.map((p: { lastSeenAt: number }) => p.lastSeenAt);
    expect(new Set(times).size).toBe(times.length);
    const peer = call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body;
    expect(peer.waiting).toEqual([]);
    expect(peer.pending.length).toBeGreaterThan(0);
  });

  it('requests-only-waiting: callers wait, nothing was refused earlier', () => {
    const { routes } = make('requests-only-waiting');
    const own = call(routes, 'GET /requests').body;
    expect(own.waiting.length).toBeGreaterThanOrEqual(3);
    expect(own.pending).toEqual([]);
    expect(call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body.pending).toEqual([]);
  });

  it('requests-expiring: one held request ends within the minute (the page counts it down to expired: its box is disabled with the reason), one waits long', () => {
    const { routes, now } = make('requests-expiring');
    const rows = call(routes, 'GET /requests').body.waiting;
    expect(rows.map((w: { secondsLeft: number }) => w.secondsLeft).sort((a: number, b: number) => a - b)[0]).toBeLessThanOrEqual(30);
    expect(rows.some((w: { secondsLeft: number }) => w.secondsLeft >= 300)).toBe(true);
    expect(call(routes, 'GET /requests').body.pending).toEqual([]);
    // The mock lists no request whose time ran out: the expired state is the page's own countdown.
    now.ms += 60_000;
    expect(call(routes, 'GET /requests').body.waiting.every((w: { secondsLeft: number }) => w.secondsLeft > 0)).toBe(true);
  });

  it('requests-many-rows: 60 refused rows of this machine and held requests on every machine (the table scrolls, the sort and the filters have work to do)', () => {
    const { routes } = make('requests-many-rows');
    const own = call(routes, 'GET /requests').body;
    expect(own.pending).toHaveLength(60);
    expect(own.waiting.length).toBeGreaterThanOrEqual(3);
    expect(call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body.waiting.length).toBeGreaterThan(0);
  });

  it('requests-refused-hide: refused rows of this machine and of the peers, to hide with Deny and bring back with Show hidden', () => {
    const { routes } = make('requests-refused-hide');
    expect(call(routes, 'GET /requests').body.pending.length).toBeGreaterThanOrEqual(3);
    expect(call(routes, 'POST /requests/remote', { body: { machine: THINK } }).body.pending.length).toBeGreaterThanOrEqual(2);
    expect(call(routes, 'POST /requests/remote', { body: { machine: MAC } }).body.pending.length).toBeGreaterThanOrEqual(1);
  });

  // MACH-174 D2/D4: what the page reads from the target before it signs a change of another machine (POST /policy-read), one scenario per state.
  describe('POST /policy-read (the base read from the target)', () => {
    const read = (name: (typeof REQUESTS_SEED_NAMES)[number], machine = THINK) => call(make(name).routes, 'POST /policy-read', { body: { machine, request: { body: {}, signature: 'x' } } });

    it('requests-two-peers: a fresh read answers the policy signed by the scenario admin key (version 4), and the Allow context carries NO copy', () => {
      const answer = read('requests-two-peers');
      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({ ok: true, read: true, target: { name: 'thinkcentre' }, version: 4, highestSeen: 4 });
      expect(answer.body.current.body).toMatchObject({ target: THINK, version: 4 });
      expect(answer.body.notes.join(' ')).toMatch(/version 4/);
    });

    it('requests-read-none: the target holds no policy: version 0, a null base and the sentence that the change builds from nothing', () => {
      const answer = read('requests-read-none');
      expect(answer.body).toMatchObject({ ok: true, read: true, version: 0, current: null });
      expect(answer.body.notes).toContain('thinkcentre has no policy yet (version 0): this change builds from nothing.');
    });

    it('requests-read-unreachable: a STATE (200, read false) with the fix and the copy held, which the Allow context also carries', () => {
      const { routes } = make('requests-read-unreachable');
      const answer = call(routes, 'POST /policy-read', { body: { machine: THINK, request: { body: {}, signature: 'x' } } });
      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({ ok: true, read: false, reason: 'unreachable', copy: { version: 3 } });
      expect(answer.body.fix).toMatch(/start thinkcentre and reload/);
      expect(call(routes, 'GET /allow/:machine', { params: { machine: THINK } }).body.current.body.version).toBe(3);
    });

    it('requests-read-unreachable-nocopy: a STATE with no copy (version 0) and a fix that says no copy is held here, and the Allow context carries none', () => {
      const { routes } = make('requests-read-unreachable-nocopy');
      const answer = call(routes, 'POST /policy-read', { body: { machine: THINK, request: { body: {}, signature: 'x' } } });
      expect(answer.body).toMatchObject({ read: false, reason: 'unreachable', copy: { version: 0, current: null } });
      expect(answer.body.fix).toMatch(/no copy is held here to sign on/);
      expect(call(routes, 'GET /allow/:machine', { params: { machine: THINK } }).body.current).toBeNull();
    });

    it('requests-read-old-build: a STATE with the update fix', () => {
      const answer = read('requests-read-old-build');
      expect(answer.body).toMatchObject({ ok: true, read: false, reason: 'peer-too-old' });
      expect(answer.body.fix).toMatch(/machine cli update/);
    });

    it('requests-read-stale: the read is fine and the Allow then answers the stale-base refusal of the daemon', () => {
      const { routes } = make('requests-read-stale');
      expect(call(routes, 'POST /policy-read', { body: { machine: THINK, request: { body: {}, signature: 'x' } } }).body.read).toBe(true);
      const refused = call(routes, 'POST /allow', { body: { policy: { body: { target: THINK, defaults: [{ shell: 'sh', command: 'uptime' }], baseVersion: 4 }, signature: 'x' } } });
      expect(refused.status).toBe(409);
      expect(refused.body.kind).toBe('stale-base');
      expect(refused.body.message).toMatch(/is at version 5.*edited from version 4: reload the page/);
    });

    it('a peer already unreachable or too old for the listing says the same when read, and an unknown machine is refused', () => {
      expect(read('requests-peer-unreachable', MAC).body).toMatchObject({ read: false, reason: 'unreachable' });
      expect(read('requests-peer-too-old', MAC).body).toMatchObject({ read: false, reason: 'peer-too-old' });
      const unknown = read('requests-two-peers', 'nobody');
      expect(unknown.status).toBe(404);
    });
  });
});
