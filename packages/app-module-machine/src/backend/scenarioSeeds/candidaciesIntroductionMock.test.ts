import { describe, expect, it } from 'vitest';
import { parseIntroductionOpened, parseIntroductionStatus } from '../../../../dsl-lib-machine/src/lib/introductionFlow.js';
import { introductionRoutes, INTRODUCTION_SEED_NAMES, type IntroductionSeedName } from '../../commons/candidaciesIntroductionMock.js';
import { MODULE_PREFIX, type MockResponse, type MockRoutes } from '../../commons/mockRoutes.js';

// The routes of "Add a machine" on mock data (what the dev-only scenarios serve): the acceptance window of the daemon, kept in a closure and moved on by the clock of the browser.
// They answer what the real routes answer (introductionRoutes.test.ts in this folder proves those): the page parses both with the same functions. The PIN is in the answer of the
// opening only.

const CLOCK_START = 2_000_000_000;
const full = (key: string): string => `${key.split(' ')[0]} ${MODULE_PREFIX}${key.slice(key.indexOf(' ') + 1)}`;
const make = (name: IntroductionSeedName, clock: { now: number } = { now: CLOCK_START }): MockRoutes => introductionRoutes(name, () => clock.now);
const call = (routes: MockRoutes, key: string, body?: unknown): MockResponse => {
  const handler = routes[full(key)];
  expect(handler, `the scenario answers no route ${key}`).toBeDefined();
  return (handler as NonNullable<typeof handler>)({ params: {}, body });
};
const status = (routes: MockRoutes) => parseIntroductionStatus(call(routes, 'GET /introduction').body);

describe('the routes of Add a machine', () => {
  it('names the five seeds of the window (the three of the approval are in candidaciesIntroductionApproveMock.test.ts)', () => {
    expect(['introduction-open', 'introduction-candidate-waiting', 'introduction-open-after-reload', 'introduction-failure-cap', 'introduction-expired'].every((n) => (INTRODUCTION_SEED_NAMES as readonly string[]).includes(n))).toBe(true);
  });

  it('answers exactly the three routes of the window, under the module prefix', () => {
    expect(Object.keys(make('introduction-open')).sort()).toEqual(['GET /introduction', 'POST /introduction', 'POST /introduction/close'].map(full).sort());
  });

  it('introduction-open: starts closed with no reason, opening answers a PIN of 4 digits once, 15 minutes and addresses, then the status is open with no PIN', () => {
    const routes = make('introduction-open');
    expect(status(routes)).toEqual({ open: false });
    const opened = call(routes, 'POST /introduction');
    expect(opened.status ?? 200).toBe(200);
    const parsed = parseIntroductionOpened(opened.body);
    expect(parsed).toMatchObject({ pin: '0427', minutes: 15, expiresAt: CLOCK_START + 900 });
    expect(parsed.addresses.length).toBeGreaterThan(1);
    const after = call(routes, 'GET /introduction').body;
    expect(JSON.stringify(after)).not.toContain('0427');
    expect(after).toMatchObject({ ok: true, open: true, expiresAt: CLOCK_START + 900, failures: 0 });
  });

  it('opening twice is refused like the daemon: 409 already-open with the fix, and no second PIN', () => {
    const routes = make('introduction-open');
    call(routes, 'POST /introduction');
    const again = call(routes, 'POST /introduction');
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ status: 409, kind: 'already-open' });
    expect((again.body as { error: string }).error).toMatch(/close/i);
    expect(JSON.stringify(again.body)).not.toContain('0427');
  });

  it('closing says closed, and a new window can be opened after it', () => {
    const routes = make('introduction-open');
    call(routes, 'POST /introduction');
    expect(parseIntroductionStatus(call(routes, 'POST /introduction/close').body)).toMatchObject({ open: false, closedBecause: 'closed' });
    expect(status(routes)).toMatchObject({ open: false, closedBecause: 'closed' });
    expect(call(routes, 'POST /introduction').status ?? 200).toBe(200);
    expect(status(routes).open).toBe(true);
  });

  it('the window expires with the clock of the browser: closed because of the timeout', () => {
    const clock = { now: CLOCK_START };
    const routes = make('introduction-open', clock);
    call(routes, 'POST /introduction');
    clock.now += 899;
    expect(status(routes).open).toBe(true);
    clock.now += 2;
    expect(status(routes)).toMatchObject({ open: false, closedBecause: 'timeout' });
  });

  it('introduction-failure-cap: starts closed after 3 wrong PINs, and a new window can be opened', () => {
    const routes = make('introduction-failure-cap');
    expect(status(routes)).toEqual({ open: false, closedBecause: 'failure-cap', failures: 3 });
    expect(call(routes, 'POST /introduction').status ?? 200).toBe(200);
    expect(status(routes)).toMatchObject({ open: true, failures: 0 });
  });

  it('introduction-expired: starts closed because the time ran out', () => {
    expect(status(make('introduction-expired'))).toMatchObject({ open: false, closedBecause: 'timeout' });
  });

  it('introduction-candidate-waiting: a machine joins a few seconds after the opening, connected and pending', () => {
    const clock = { now: CLOCK_START };
    const routes = make('introduction-candidate-waiting', clock);
    call(routes, 'POST /introduction');
    expect(status(routes).candidate).toBeUndefined();
    clock.now += 10;
    expect(status(routes).candidate).toMatchObject({ name: 'mac-m2', connected: true, status: 'pending' });
  });

  it('introduction-open-after-reload: a window is already open with a candidate, and nothing shows a PIN; Open a new window needs the close first', () => {
    const routes = make('introduction-open-after-reload');
    const now = status(routes);
    expect(now).toMatchObject({ open: true, failures: 1, candidate: { name: 'mac-m2' } });
    expect(JSON.stringify(call(routes, 'GET /introduction').body)).not.toMatch(/\b\d{4}\b/);
    expect(call(routes, 'POST /introduction').status).toBe(409);
    call(routes, 'POST /introduction/close');
    expect(call(routes, 'POST /introduction').status ?? 200).toBe(200);
  });

  it('every answer of the mock is read by the same strict parsers as the page', () => {
    for (const name of INTRODUCTION_SEED_NAMES) {
      const routes = make(name);
      expect(() => status(routes), name).not.toThrow();
    }
  });
});
