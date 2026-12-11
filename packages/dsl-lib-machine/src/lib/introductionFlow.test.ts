import { describe, expect, it, vi } from 'vitest';
import type { AllowApi } from './allowFlow.js';
import { closeIntroduction, closedSentence, joinCommand, minutesLeft, openIntroduction, parseIntroductionOpened, parseIntroductionStatus, readIntroduction, readIntroductionCandidates, rejectIntroductionCandidate } from './introductionFlow.js';

// The acceptance window opened from the page (decision 179, relay-free.md 3.5): the calls to the module routes and the strict reading of their answers. The PIN is in
// the answer of the opening ONLY; an answer that is not what the daemon promises is an error that names it, never an empty state.

const OPENED = { ok: true, pin: '0427', minutes: 15, expiresAt: 1_800_000_900, addresses: ['192.168.1.20:47921', 'midgard2.local:47921'] };

describe('parseIntroductionOpened', () => {
  it('reads the PIN (4 digits, leading zeros kept), the expiry and the addresses', () => {
    expect(parseIntroductionOpened(OPENED)).toEqual({ pin: '0427', minutes: 15, expiresAt: 1_800_000_900, addresses: ['192.168.1.20:47921', 'midgard2.local:47921'] });
  });

  it('keeps the address problem the daemon names', () => {
    expect(parseIntroductionOpened({ ...OPENED, addresses: [], addressProblem: 'no network address found' })).toMatchObject({ addresses: [], addressProblem: 'no network address found' });
  });

  it.each([
    ['not an object', 'x'],
    ['not ok', { ...OPENED, ok: false }],
    ['a PIN of 3 digits', { ...OPENED, pin: '427' }],
    ['a PIN with a letter', { ...OPENED, pin: '04a7' }],
    ['a PIN that is a number', { ...OPENED, pin: 427 }],
    ['the old field `key` instead of `pin`', { ok: true, key: 'ABCD-EFGH', minutes: 15, expiresAt: 1, addresses: [] }],
    ['an expiry that is not a number', { ...OPENED, expiresAt: 'soon' }],
    ['addresses that are not a list of text', { ...OPENED, addresses: [1] }],
  ])('refuses %s, naming the cause and the fix, without repeating a PIN', (_name, answer) => {
    let message = '';
    try {
      parseIntroductionOpened(answer);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/the daemon answered the acceptance window with something this page does not understand/);
    expect(message).toMatch(/update/);
    expect(message).not.toContain('0427');
    expect(message).not.toContain('427');
  });
});

describe('parseIntroductionStatus', () => {
  it('reads an open window with its failures and its candidate, and no PIN', () => {
    const candidate = { id: 'c1', name: 'mac-m2', hostname: 'mac-m2.local', address: '192.168.1.30:50001', connected: true, status: 'pending' };
    expect(parseIntroductionStatus({ ok: true, open: true, expiresAt: 1_800_000_600, failures: 1, candidate })).toEqual({ open: true, expiresAt: 1_800_000_600, failures: 1, candidate });
  });

  it('reads a closed window and why', () => {
    expect(parseIntroductionStatus({ ok: true, open: false, closedBecause: 'failure-cap', failures: 3 })).toEqual({ open: false, closedBecause: 'failure-cap', failures: 3 });
  });

  it('never exposes a `pin` field even if an answer carried one', () => {
    const out = parseIntroductionStatus({ ok: true, open: true, expiresAt: 1, failures: 0, pin: '1234' });
    expect(out).not.toHaveProperty('pin');
    expect(JSON.stringify(out)).not.toContain('1234');
  });

  it.each([
    ['not an object', null],
    ['no open flag', { ok: true }],
    ['an unknown closing reason', { ok: true, open: false, closedBecause: 'dancing' }],
    ['an open window with no expiry', { ok: true, open: true }],
    ['a candidate without a name', { ok: true, open: true, expiresAt: 1, candidate: { id: 'c', status: 'pending' } }],
  ])('refuses %s, naming the answer', (_name, answer) => {
    expect(() => parseIntroductionStatus(answer)).toThrow(/the daemon answered the acceptance window with something this page does not understand/);
  });
});

function fakeApi(answers: { get?: unknown; post?: Record<string, unknown> }): AllowApi & { calls: string[]; elevate: ReturnType<typeof vi.fn> } {
  const calls: string[] = [];
  return {
    calls,
    elevate: vi.fn(async () => undefined),
    get: async (path: string) => {
      calls.push(`GET ${path}`);
      return answers.get;
    },
    post: async (path: string, body: unknown) => {
      calls.push(`POST ${path} ${body === undefined ? '' : JSON.stringify(body)}`.trimEnd());
      return answers.post?.[path];
    },
  } as never;
}

describe('the calls', () => {
  it('open: the app-core PIN first (the route is sensitive), then POST /introduction with no body, and the PIN of the answer', async () => {
    const api = fakeApi({ post: { '/introduction': OPENED } });
    const out = await openIntroduction(api);
    expect(api.elevate).toHaveBeenCalledTimes(1);
    expect(api.calls).toEqual(['POST /introduction']);
    expect(out.pin).toBe('0427');
  });

  it('read: GET /introduction and no app-core PIN', async () => {
    const api = fakeApi({ get: { ok: true, open: false } });
    expect(await readIntroduction(api)).toEqual({ open: false });
    expect(api.elevate).not.toHaveBeenCalled();
    expect(api.calls).toEqual(['GET /introduction']);
  });

  it('close: the app-core PIN first, then POST /introduction/close', async () => {
    const api = fakeApi({ post: { '/introduction/close': { ok: true, open: false, closedBecause: 'closed', failures: 0 } } });
    expect(await closeIntroduction(api)).toEqual({ open: false, closedBecause: 'closed', failures: 0 });
    expect(api.elevate).toHaveBeenCalledTimes(1);
  });

  it('a refusal of the module (already open, no admin key...) is the rejection of the call: the sentence is the server one', async () => {
    const api = fakeApi({});
    api.post = async () => {
      throw new Error('a window is already open: close it first');
    };
    await expect(openIntroduction(api)).rejects.toThrow('a window is already open: close it first');
  });
});

describe('the sentences', () => {
  it('the command to type on the new machine names the address exactly', () => {
    expect(joinCommand('192.168.1.20:47921')).toBe('machine join --via 192.168.1.20:47921');
  });

  it('minutesLeft rounds up and never goes below zero', () => {
    expect(minutesLeft(1000 + 61, 1000)).toBe(2);
    expect(minutesLeft(1000 + 60, 1000)).toBe(1);
    expect(minutesLeft(1000 + 1, 1000)).toBe(1);
    expect(minutesLeft(1000, 1000)).toBe(0);
    expect(minutesLeft(900, 1000)).toBe(0);
  });

  it('says why a window closed, with what to do next', () => {
    expect(closedSentence('failure-cap')).toBe('Closed after 3 wrong PINs. Open a new window to try again.');
    expect(closedSentence('timeout')).toMatch(/expired/);
    expect(closedSentence('closed')).toMatch(/closed/i);
    expect(closedSentence('decided')).toMatch(/decision/);
    expect(closedSentence('stopped')).toMatch(/daemon/);
    expect(closedSentence(undefined)).toBeUndefined();
  });
});

// The machine that joined, approved or rejected from the page (relay-free.md 3.1 steps 5 and 6): the list the module serves (public values, enough to compute the security code) and the rejection.
const ROW = {
  id: 'Zm9vYmFyYmF6cXV4MTIzNA',
  name: 'mac-m2',
  hostname: 'mac-m2.local',
  observedIp: '192.168.1.30:50412',
  uuid: '0b8a7a52-7f0d-4f0e-8a56-2f0d3a1c9e11',
  identityPublicKey: 'AAAA',
  random: 'BBBB',
  code: 'QQDN-Y0E7-Y645-8SKD',
  rebind: false,
  policyMode: 'admin',
  ageText: '20 s',
  expiresAt: 1_800_000_800,
  problems: [] as string[],
  canApprove: true,
  source: 'introduction',
};

describe('readIntroductionCandidates', () => {
  it('reads the rows of the window as rows to approve: the key and random as received, the code, the source, no relay field', async () => {
    const api = fakeApi({});
    api.get = async (path: string) => {
      expect(path).toBe('/introduction/candidates');
      return { candidates: [ROW], count: 1 };
    };
    const rows = await readIntroductionCandidates(api);
    expect(rows).toEqual([{ id: ROW.id, name: 'mac-m2', hostname: 'mac-m2.local', uuid: ROW.uuid, observedIp: ROW.observedIp, identityPublicKey: 'AAAA', random: 'BBBB', code: ROW.code, rebind: false, problems: [], policyMode: 'admin', source: 'introduction' }]);
  });

  it('keeps the problems of a candidate that cannot be approved', async () => {
    const api = fakeApi({});
    api.get = async () => ({ candidates: [{ ...ROW, uuid: undefined, problems: ['the candidacy carries no uuid'], canApprove: false }], count: 1 });
    expect((await readIntroductionCandidates(api))[0]).toMatchObject({ uuid: undefined, problems: ['the candidacy carries no uuid'] });
  });

  it.each([
    ['not an object', 'x'],
    ['no list', { count: 0 }],
    ['a row without an id', { candidates: [{ ...ROW, id: '' }] }],
    ['a row whose problems are not text', { candidates: [{ ...ROW, problems: [1] }] }],
    ['a row of another source', { candidates: [{ ...ROW, source: 'relay' }] }],
  ])('refuses %s: the module and the page are not the same version, with the fix', async (_name, answer) => {
    const api = fakeApi({});
    api.get = async () => answer;
    await expect(readIntroductionCandidates(api)).rejects.toThrow(/not the same version.*update/s);
  });
});

describe('rejectIntroductionCandidate', () => {
  it('asks the app-core PIN, then posts the name only (it words the message) to the route of the candidate, and returns the sentence of the module', async () => {
    const api = fakeApi({});
    const post = vi.fn(async () => ({ ok: true, id: ROW.id, message: 'mac-m2 rejected: the candidate is told now, and the window is closed' }));
    api.post = post as never;
    expect(await rejectIntroductionCandidate(api, { id: ROW.id, name: 'mac-m2' })).toBe('mac-m2 rejected: the candidate is told now, and the window is closed');
    expect(api.elevate).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(`/introduction/candidates/${ROW.id}/reject`, { name: 'mac-m2' });
  });

  it('a refusal of the module is the error, as it is worded (cause and fix)', async () => {
    const api = fakeApi({});
    api.post = async () => {
      throw new Error('"mac-m2" is no longer connected: ask it to run `machine join --via <address>` again');
    };
    await expect(rejectIntroductionCandidate(api, { id: ROW.id, name: 'mac-m2' })).rejects.toThrow(/no longer connected/);
  });
});
