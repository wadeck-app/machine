import { appendAudit, GENESIS_HASH, summarizeRequests, type InputDeclaration, type Json } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { remoteRequestsPage, requestsPage, RequestsAnswerError } from './requests.js';

const PEER = '11111111-1111-4111-8111-111111111111';
const SELF = '22222222-2222-4222-8222-222222222222';
const NOW = Math.floor(Date.UTC(2026, 10, 20, 22, 0, 0) / 1000);
const iso = (offset: number) => new Date((NOW + offset) * 1000).toISOString();

/** A real hash-chained log, the lines the daemon writes. */
function lines(entries: Array<Record<string, Json>>): string[] {
  const out: string[] = [];
  let prev = GENESIS_HASH;
  entries.forEach((entry, seq) => {
    const r = appendAudit({ prevHash: prev, seq, entry });
    out.push(r.line);
    prev = r.hash;
  });
  return out;
}

const refusal = (offset: number, command: string): Record<string, Json> => ({ ts: iso(offset), event: 'refused', source: PEER, reason: 'not-listed', id: `i${offset}`, shell: 'sh', command });

/** What the daemon command `requests` answers (the same reader as the CLI), through JSON like the real HTTP call. */
function daemonAnswer(audit: string[], over: Record<string, unknown> = {}): unknown {
  const summary = summarizeRequests(audit, { now: NOW, isAllowed: () => false, nameOf: (u) => (u === PEER ? 'thinkcentre' : undefined) });
  return JSON.parse(JSON.stringify({ initialized: true, ok: true, self: { uuid: SELF, name: 'target' }, policyMode: 'admin', adminKeyHere: false, logFile: '/x/audit.log', logPresent: true, now: NOW, summary, problems: [], ...over }));
}

describe('requestsPage (the Requests page, local machine)', () => {
  const audit = lines([
    refusal(-3 * 3600, 'ls'),
    refusal(-300, 'ls'),
    refusal(-60, 'df -h'),
    { ts: iso(-30), event: 'accepted', source: PEER, id: 'r1', shell: 'sh', command: 'uptime' },
    { ts: iso(-29), event: 'completed', id: 'r1', exitCode: 0, timedOut: false, truncated: false, durationMs: 1500 },
    { ts: iso(-10), event: 'session-closed', source: PEER, reason: 'too-many-refusals', refusals: 21 },
  ]);

  it('builds the pending rows, newest first, with humanized ages and the exact next command', () => {
    const page = requestsPage(daemonAnswer(audit), NOW);
    expect(page.count).toBe(2);
    expect(page.pending.map((p) => p.command)).toEqual(['df -h', 'ls']);
    expect(page.pending[1]).toMatchObject({
      peerText: 'thinkcentre',
      shell: 'sh',
      countText: '2 times',
      firstSeenText: '3 h ago',
      lastSeenText: '5 min ago',
      nextCommand: 'machine admin allow target --shell sh -- ls',
    });
    expect(page.pending[0]?.nextCommand).toBe('machine admin allow target --shell sh -- "df -h"');
  });

  it('builds the history rows: runs with exit code and duration, refusals with their reason, session events', () => {
    const page = requestsPage(daemonAnswer(audit), NOW);
    const text = page.history.map((h) => `${h.kind}: ${h.text}`);
    expect(text).toContain('run: sh "uptime" -> exit 0 in 1.5 s');
    expect(text).toContain('refused: Refused: the command is not on ... sh "df -h"');
    expect(text).toContain('session: The connection with thinkcentre was closed after 21 refused messages');
    // Newest first: the most recent entry opens the list.
    expect(page.history[0]?.whenText).toBe('10 s ago');
    // The epoch seconds of the entry: Clear history of the page compares with it.
    expect(page.history[0]?.at).toBe(NOW - 10);
  });

  it('gives each history row a Kind tooltip and tone and a What tooltip with the raw event (task 259)', () => {
    const page = requestsPage(
      daemonAnswer(
        lines([
          { ts: iso(-20), event: 'daemon-stopping', reason: 'command', holds: 0, running: 0 },
          { ts: iso(-10), event: 'request-notice-end', source: PEER, id: 'n1', outcome: 'allowed' },
          { ts: iso(-5), event: 'refused', source: PEER, reason: 'unknown-message' },
        ]),
      ),
      NOW,
    );
    const [refused, ended, stopping] = page.history;
    expect(refused).toMatchObject({ kind: 'refused', kindTone: 'warning', textTitle: expect.stringContaining('unknown-message') });
    expect(refused?.text).toBe('Refused: thinkcentre sent a message this ... (machine cli update)');
    expect(refused?.kindTitle).toMatch(/refused/i);
    expect(ended).toMatchObject({ text: 'thinkcentre told us a request ended: it was allowed', kindTone: 'success', textTitle: expect.stringContaining('request-notice-end') });
    expect(stopping).toMatchObject({ kindTone: 'warning', textTitle: expect.stringContaining('daemon-stopping') });
    expect(stopping?.text).not.toContain('daemon-stopping');
  });

  it('shows only the 10 newest history entries, newest first, and says how many exist', () => {
    const many = lines(Array.from({ length: 25 }, (_, i) => refusal(-(25 - i) * 10, `cmd-${i}`)));
    const page = requestsPage(daemonAnswer(many), NOW);
    expect(page.history).toHaveLength(10);
    expect(page.history[0]?.text).toContain('cmd-24');
    expect(page.history[9]?.text).toContain('cmd-15');
    expect(page.notes.join(' ')).toMatch(/10 newest of 25 entries/);
  });

  it('says in mode local that the command is run on the machine itself', () => {
    const page = requestsPage(daemonAnswer(audit, { policyMode: 'local' }), NOW);
    expect(page.pending[0]?.nextCommand).toBe('machine policy allow --shell sh -- "df -h"');
    expect(page.pending[0]?.nextWhere).toMatch(/on target/);
  });

  it('carries the broken chain as a warning with the line, and keeps what is readable', () => {
    const broken = [...audit];
    broken[3] = (broken[3] as string).replace('uptime', 'EVIL');
    const page = requestsPage(daemonAnswer(broken), NOW);
    expect(page.chainOk).toBe(false);
    expect(page.chainText).toMatch(/broken at line 4/);
    expect(page.chainText).toMatch(/Keep a copy/);
    expect(page.pending.length).toBe(2);
    expect(page.history.some((h) => h.unverified)).toBe(true);
  });

  it('says there is no audit log yet rather than showing a bare empty table', () => {
    const page = requestsPage(daemonAnswer([], { logPresent: false }), NOW);
    expect(page.pending).toEqual([]);
    expect(page.emptyMessage).toMatch(/no request ever reached this machine/i);
  });

  // D-requests-peek: every machine may ask the others WITHOUT the admin key (a peer answers when it lists this machine among its notice recipients), so the page of a machine
  // without the admin key pulls too; the peer that refuses says why, with the fix. Allow stays admin only (see the Allow note).
  it('offers the other machines to every machine: the admin key is not needed to list them', () => {
    const admin = requestsPage(daemonAnswer(audit, { adminKeyHere: true }), NOW);
    expect(admin.remote).toEqual({ available: true, note: '' });
    expect(admin.remoteNote).toBe('');
    const other = requestsPage(daemonAnswer(audit, { adminKeyHere: false }), NOW);
    expect(other.remote).toEqual({ available: true, note: '' });
    expect(other.remoteNote).toBe('');
    expect(other.allow.available).toBe(false);
  });

  describe('the Allow button (decision 76)', () => {
    it('is offered on the admin machine in mode admin: the rows carry what the confirmation names (machine, shell, exact command)', () => {
      const page = requestsPage(daemonAnswer(audit, { adminKeyHere: true }), NOW);
      expect(page.allow).toEqual({ available: true, machine: { uuid: SELF, name: 'target' }, note: '' });
      expect(page.pending.map((p) => [p.shell, p.command])).toEqual([['sh', 'df -h'], ['sh', 'ls']]);
    });

    it('is not offered without the admin key here, and says where to do it', () => {
      const page = requestsPage(daemonAnswer(audit, { adminKeyHere: false }), NOW);
      expect(page.allow.available).toBe(false);
      expect(page.allow.note).toMatch(/only the admin machine can allow/i);
      expect(page.allow.note).toMatch(/machine admin allow/);
    });

    it('is not offered in mode local: that machine signs its own list, the note names `machine policy allow`', () => {
      const page = requestsPage(daemonAnswer(audit, { adminKeyHere: true, policyMode: 'local' }), NOW);
      expect(page.allow.available).toBe(false);
      expect(page.allow.note).toMatch(/manages its own allow list/);
      expect(page.allow.note).toMatch(/machine policy allow/);
      // MACH-161: a set has no per-row command and no admin command in this mode: its own note.
      expect(page.allow.setNote).toMatch(/machine policy allow-set.*machine policy deny-set/);
      expect(page.allow.setNote).not.toMatch(/machine admin allow-set/);
    });
  });

  it('shows no verification code and nothing from the keys', () => {
    expect(JSON.stringify(requestsPage(daemonAnswer(audit), NOW))).not.toMatch(/verification|code"/i);
  });

  it('refuses an answer that is not what the daemon command returns, with the fix', () => {
    expect(() => requestsPage({ nope: true }, NOW)).toThrow(RequestsAnswerError);
    expect(() => requestsPage({ nope: true }, NOW)).toThrow(/machine cli update/);
  });

  it('a daemon that is not initialized is reported with its own message', () => {
    expect(() => requestsPage({ initialized: false, message: 'run machine init' }, NOW)).toThrow(/machine init/);
  });
});

describe('requestsPage: request notices (request-notices.md, phase 2)', () => {
  const REPORTER = '33333333-3333-4333-8333-333333333333';
  const REQ = 'aaaa1111-0000-4000-8000-000000000000';
  const stored = (over: Record<string, unknown> = {}) => ({ machine: REPORTER, machineName: 'laptop', receivedAt: NOW - 20, id: REQ, peer: PEER, peerName: 'thinkcentre', shell: 'sh', command: 'ls -l', commandTruncated: false, state: 'held', deadline: NOW + 580, ts: NOW - 30, ...over });

  // Queue-owner report 2026-12-05: the Allow of a notice row wrote an entry that declares no input, the held run ended input-not-allowed.
  it('keeps the stdin declaration of the caller on the notice row, and does not show a notice whose declaration is not valid (counted, never shown as a request that needs no input)', () => {
    const decl = { format: 'text', maxBytes: 16384, chars: ['letters', 'digits', 'slash', 'plus', 'equal'] };
    expect(requestsPage(daemonAnswer([], { notices: [stored({ inputDecl: decl })] }), NOW).notices[0]?.inputDecl).toEqual(decl);
    // A refused notice keeps it as well (MACH-117).
    expect(requestsPage(daemonAnswer([], { notices: [stored({ state: 'refused', deadline: null, inputDecl: decl })] }), NOW).notices[0]).toMatchObject({ state: 'refused', inputDecl: decl });
    expect(requestsPage(daemonAnswer([], { notices: [stored()] }), NOW).notices[0]).not.toHaveProperty('inputDecl');
    const bad = requestsPage(daemonAnswer([], { notices: [stored({ inputDecl: { format: 'text', maxBytes: 1, chars: ['nope'] } })] }), NOW);
    expect(bad.notices).toEqual([]);
    expect(bad.noticesError).not.toBe('');
  });

  it('turns a held notice into a row of the machine that REPORTED it, counting down from the hold length minus the time since it arrived (no clock of the target needed)', () => {
    const page = requestsPage(daemonAnswer([], { notices: [stored()] }), NOW);
    expect(page.noticesError).toBe('');
    expect(page.notices).toEqual([
      { id: REQ, machine: REPORTER, machineName: 'laptop', peerText: 'thinkcentre', peer: PEER, shell: 'sh', command: 'ls -l', commandTruncated: false, state: 'held', secondsLeft: 590, receivedAt: NOW - 20 },
    ]);
  });

  it('a refused notice has no countdown', () => {
    const page = requestsPage(daemonAnswer([], { notices: [stored({ state: 'refused', deadline: null })] }), NOW);
    expect(page.notices[0]).toMatchObject({ state: 'refused', secondsLeft: null });
  });

  it('the countdown never goes below zero', () => {
    const page = requestsPage(daemonAnswer([], { notices: [stored({ deadline: NOW - 100, ts: NOW - 130, receivedAt: NOW - 120 })] }), NOW);
    expect(page.notices[0]?.secondsLeft).toBe(0);
  });

  // The user's report: a request held on another machine is on the Requests page (as a notice) but the menu number said 0.
  it('live notices count in the tab indicator (they wait for the owner here even if the other machine is not verified), expired ones do not', () => {
    expect(requestsPage(daemonAnswer([], { notices: [stored()] }), NOW).count).toBe(1);
    expect(requestsPage(daemonAnswer([], { notices: [stored(), stored({ id: 'bbbb0001-0000-4000-8000-000000000000' })] }), NOW).count).toBe(2);
  });

  // The user's report: the menu said 11, the page said 1. The page lists a refused command reported many times ONCE (machine, peer, shell, command): the menu counts the same rows.
  it('the menu number counts a refused command reported many times once, like the page rows', () => {
    const refusedTwice = [stored({ id: 'aaaa0001-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null }), stored({ id: 'aaaa0002-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null })];
    expect(requestsPage(daemonAnswer([], { notices: refusedTwice }), NOW).count).toBe(1);
    const other = stored({ id: 'aaaa0003-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null, command: 'uname -a' });
    expect(requestsPage(daemonAnswer([], { notices: [...refusedTwice, other] }), NOW).count).toBe(2);
  });

  it('a damaged store is reported with the daemon message, never silently', () => {
    const page = requestsPage(daemonAnswer([], { notices: [], noticesError: 'notices.json is damaged: delete it' }), NOW);
    expect(page.notices).toEqual([]);
    expect(page.noticesError).toBe('notices.json is damaged: delete it');
  });

  it('the held notices past their deadline (expiredNotices) become expired rows with no countdown, apart from the live notices; a refused one never is', () => {
    const page = requestsPage(daemonAnswer([], { notices: [stored({ state: 'refused', deadline: null })], expiredNotices: [stored({ id: 'bbbb2222-0000-4000-8000-000000000000', deadline: NOW - 100, ts: NOW - 700, receivedAt: NOW - 650 })] }), NOW);
    expect(page.notices.map((n) => n.state)).toEqual(['refused']);
    expect(page.expired).toHaveLength(1);
    expect(page.expired[0]).toMatchObject({ id: 'bbbb2222-0000-4000-8000-000000000000', machine: REPORTER, machineName: 'laptop', state: 'held', secondsLeft: 0 });
    expect(page.noticesError).toBe('');
  });

  it('expired notices do not count in the tab indicator and an older daemon without the field gives none (no error: it hides them itself)', () => {
    expect(requestsPage(daemonAnswer([], { notices: [], expiredNotices: [stored({ deadline: NOW - 1 })] }), NOW).count).toBe(0);
    const older = requestsPage(daemonAnswer([], { notices: [] }), NOW);
    expect(older.expired).toEqual([]);
    expect(older.noticesError).toBe('');
  });

  it('an expiredNotices field that is not a list is reported, with the fix', () => {
    const page = requestsPage(daemonAnswer([], { notices: [], expiredNotices: 'x' }), NOW);
    expect(page.expired).toEqual([]);
    expect(page.noticesError).toMatch(/expired.*unexpected.*machine cli update/);
  });

  it('an older daemon that does not report notices is named, with the fix', () => {
    const page = requestsPage(daemonAnswer([]), NOW);
    expect(page.notices).toEqual([]);
    expect(page.noticesError).toMatch(/does not report request notices.*machine cli update/);
  });

  it('a notices field that is not a list is reported', () => {
    const page = requestsPage(daemonAnswer([], { notices: 'x' }), NOW);
    expect(page.noticesError).toMatch(/unexpected.*machine cli update/);
  });

  it('a notice that is not shaped like a stored notice is reported and skipped, the others stay', () => {
    const page = requestsPage(daemonAnswer([], { notices: [{ nope: 1 }, stored()] }), NOW);
    expect(page.notices).toHaveLength(1);
    expect(page.noticesError).toMatch(/1 request notice.*not shown/);
  });
});

describe('remoteRequestsPage', () => {
  it('humanizes the peer answer like the local pending list, with the command to run for that peer', () => {
    const page = remoteRequestsPage(
      {
        type: 'requests-list',
        id: 'x',
        machine: { uuid: SELF, name: 'laptop' },
        policyMode: 'admin',
        now: NOW,
        chain: { ok: true },
        pendingTotal: 3,
        allowedNow: 1,
        truncated: true,
        waiting: [],
        pending: [{ peer: PEER, peerName: 'thinkcentre', shell: 'sh', command: 'ls', count: 1, firstSeen: NOW - 600, lastSeen: NOW - 600, reason: 'not-listed' }],
      },
      NOW,
    );
    expect(page.machine.name).toBe('laptop');
    expect(page.pending[0]).toMatchObject({ countText: '1 time', nextCommand: 'machine admin allow laptop --shell sh -- ls', lastSeenText: '10 min ago', lastSeenAt: NOW - 600 });
    expect(page.notes.join(' ')).toMatch(/Showing 1 of 3/);
    // Requests already allowed are not listed and not mentioned: a line about them is noise.
    expect(page.notes.join(' ')).not.toMatch(/earlier request/);
  });

  it('says which clock is off, by how much and the fix, above 30 s only', () => {
    const answer = (now: number) => ({ type: 'requests-list' as const, id: 'x', machine: { uuid: SELF, name: 'laptop' }, policyMode: 'admin' as const, now, chain: { ok: true as const }, pendingTotal: 0, allowedNow: 0, truncated: false, waiting: [], pending: [] });
    expect(remoteRequestsPage(answer(NOW - 31), NOW).notes.join(' ')).toMatch(/laptop's clock is 31 s behind this machine .*fix its time sync/);
    expect(remoteRequestsPage(answer(NOW - 30), NOW).notes.join(' ')).not.toMatch(/clock/);
  });

  it('carries the requests the peer HOLDS: seconds left by the clock of the peer, the exact allow command for that peer, an Allow capability, and no Deny button', () => {
    const page = remoteRequestsPage(
      {
        type: 'requests-list',
        id: 'x',
        machine: { uuid: SELF, name: 'laptop' },
        policyMode: 'admin',
        now: NOW + 3000,
        chain: { ok: true },
        pendingTotal: 0,
        allowedNow: 0,
        truncated: false,
        waiting: [{ id: 'aaaa1111-0000-4000-8000-000000000000', peer: PEER, peerName: 'thinkcentre', shell: 'cmd', command: 'hostname', since: NOW + 2940, deadline: NOW + 3540 }],
        pending: [],
      },
      NOW,
    );
    expect(page.waiting).toHaveLength(1);
    expect(page.waiting[0]).toMatchObject({ id: 'aaaa1111-0000-4000-8000-000000000000', peerText: 'thinkcentre', shell: 'cmd', command: 'hostname', secondsLeft: 540, askedText: '60 s ago', askedSecondsAgo: 60, nextCommand: 'machine admin allow laptop --shell cmd -- hostname' });
    expect(page.allow).toEqual({ available: true, machine: { uuid: SELF, name: 'laptop' }, note: '' });
    expect(page.count).toBe(1);
    // The Deny of a request held elsewhere goes through the daemon (decision 85): the note names the CLI form.
    expect(page.denyNote).toMatch(/machine requests laptop --deny <id>/);
  });

  it('a peer in mode local cannot be allowed from the admin machine: the capability says why and the command is the local one', () => {
    const page = remoteRequestsPage(
      { type: 'requests-list', id: 'x', machine: { uuid: SELF, name: 'laptop' }, policyMode: 'local', now: NOW, chain: { ok: true }, pendingTotal: 0, allowedNow: 0, truncated: false, waiting: [{ id: 'aaaa1111-0000-4000-8000-000000000000', peer: PEER, shell: 'sh', command: 'ls', since: NOW - 5, deadline: NOW + 100 }], pending: [] },
      NOW,
    );
    expect(page.allow.available).toBe(false);
    expect(page.allow.note).toMatch(/laptop manages its own allow list/);
    expect(page.waiting[0]?.nextCommand).toBe('machine policy allow --shell sh -- ls');
    expect(page.allow.setNote).toMatch(/laptop manages its own allow list.*machine policy allow-set/);
  });
});

describe('requestsPage (held requests, `machine run --wait`)', () => {
  const held = (offset: number, id: string, command: string, deadlineOffset: number): Record<string, Json> => ({ ts: iso(offset), event: 'held', source: PEER, id, shell: 'sh', command, deadline: NOW + deadlineOffset });
  const audit = lines([held(-60, 'h1', 'df -h', 540), held(-20, 'h2', 'ls', 100), refusal(-300, 'uptime')]);

  it('lists the held requests soonest deadline first, with the seconds left computed from the daemon clock', () => {
    const page = requestsPage(daemonAnswer(audit), NOW + 10);
    expect(page.waiting.map((w) => w.command)).toEqual(['ls', 'df -h']);
    expect(page.waiting[0]).toMatchObject({ id: 'h2', peer: PEER, peerText: 'thinkcentre', shell: 'sh', secondsLeft: 100, askedText: '30 s ago', askedSecondsAgo: 30, nextCommand: 'machine admin allow target --shell sh -- ls' });
    expect(page.waiting[1]).toMatchObject({ id: 'h1', secondsLeft: 540, nextCommand: 'machine admin allow target --shell sh -- "df -h"' });
    expect(page.waiting[0]?.nextWhere).toMatch(/admin machine/);
  });

  it('uses the clock of the daemon, not the one of this process, for the seconds left', () => {
    const answer = daemonAnswer(audit, { now: NOW + 50 });
    expect(requestsPage(answer, NOW + 5000).waiting[0]?.secondsLeft).toBe(50);
  });

  it('counts waiting and pending together for the tab indicator', () => {
    const page = requestsPage(daemonAnswer(audit), NOW);
    expect(page.pending).toHaveLength(1);
    expect(page.count).toBe(3);
  });

  it('says in mode local that the owner runs `machine policy allow` on the machine', () => {
    const page = requestsPage(daemonAnswer(audit, { policyMode: 'local' }), NOW);
    expect(page.waiting[0]?.nextCommand).toBe('machine policy allow --shell sh -- ls');
    expect(page.waiting[0]?.nextWhere).toMatch(/on target/);
  });

  it('has an empty list, not a missing one, when nothing is held', () => {
    const page = requestsPage(daemonAnswer(lines([refusal(-300, 'ls')])), NOW);
    expect(page.waiting).toEqual([]);
    expect(page.count).toBe(1);
  });

  it('an answer without `waiting` (a daemon older than the module) is refused with the fix, not shown as empty', () => {
    const answer = daemonAnswer(audit) as { summary: Record<string, unknown> };
    delete answer.summary['waiting'];
    expect(() => requestsPage(answer, NOW)).toThrow(/machine cli update/);
  });
});

describe('requestsPage: the renewal of a held request (exhausted or expired entry)', () => {
  const renewal = { reason: 'exhausted', entry: 'orch stop', typed: false, own: false, maxCalls: 1, used: 1, note: 'entry used 1 of 1 call(s)' };
  const heldRenew = (extra: Record<string, Json> = {}): Record<string, Json> => ({ ts: iso(-20), event: 'held', source: PEER, id: 'h1', shell: 'sh', command: 'orch stop', deadline: NOW + 100, renewal, ...extra });

  it('a waiting row carries the renewal and its allow command replaces the entry (--renew)', () => {
    const page = requestsPage(daemonAnswer(lines([heldRenew()])), NOW);
    expect(page.waiting[0]?.renewal).toEqual(renewal);
    expect(page.waiting[0]?.nextCommand).toBe('machine admin allow target --renew --shell sh --times 1 -- "orch stop"');
  });

  it('a plain held request has no renewal key', () => {
    const page = requestsPage(daemonAnswer(lines([{ ts: iso(-20), event: 'held', source: PEER, id: 'h2', shell: 'sh', command: 'ls', deadline: NOW + 100 }])), NOW);
    expect(page.waiting[0]).not.toHaveProperty('renewal');
  });

  const REPORTER = '33333333-3333-4333-8333-333333333333';
  const stored = (over: Record<string, unknown> = {}) => ({ machine: REPORTER, machineName: 'laptop', receivedAt: NOW - 20, id: 'aaaa1111-0000-4000-8000-000000000000', peer: PEER, peerName: 'thinkcentre', shell: 'sh', command: 'orch stop', commandTruncated: false, state: 'held', deadline: NOW + 580, ts: NOW - 30, ...over });

  it('a notice row carries a valid renewal', () => {
    expect(requestsPage(daemonAnswer([], { notices: [stored({ renewal })] }), NOW).notices[0]?.renewal).toEqual(renewal);
  });

  it('a notice with a malformed renewal is not shown and is counted (loud, not silently plain)', () => {
    const page = requestsPage(daemonAnswer([], { notices: [stored({ renewal: { reason: 'weird' } })] }), NOW);
    expect(page.notices).toEqual([]);
    expect(page.noticesError).toMatch(/1 request notice.*not shown/);
  });

  it('a remote waiting row (requests-list answer) carries the renewal too', () => {
    const answer = { type: 'requests-list' as const, id: 'x', machine: { uuid: SELF, name: 'laptop' }, policyMode: 'admin' as const, now: NOW, chain: { ok: true as const }, pendingTotal: 0, allowedNow: 0, truncated: false, waiting: [{ id: 'aaaa1111-0000-4000-8000-000000000000', peer: PEER, shell: 'sh', command: 'orch stop', since: NOW - 5, deadline: NOW + 100, renewal }], pending: [] };
    expect(remoteRequestsPage(answer as never, NOW).waiting[0]?.renewal).toEqual(renewal);
  });
});

describe('requestsPage: what the caller asked for (decision 96)', () => {
  const ask = { times: 3, why: 'rerun after the fix' };
  const heldAsk = (extra: Record<string, Json> = {}): Record<string, Json> => ({ ts: iso(-20), event: 'held', source: PEER, id: 'k1', shell: 'sh', command: 'orch deploy', deadline: NOW + 100, ask, ...extra });

  it('a waiting row carries the ask and its allow command suggests --times 3 (the owner edits it)', () => {
    const page = requestsPage(daemonAnswer(lines([heldAsk()])), NOW);
    expect(page.waiting[0]?.ask).toEqual(ask);
    expect(page.waiting[0]?.nextCommand).toBe('machine admin allow target --shell sh --times 3 -- "orch deploy"');
  });

  it('a held request that asked nothing has no ask key', () => {
    const page = requestsPage(daemonAnswer(lines([{ ts: iso(-20), event: 'held', source: PEER, id: 'k2', shell: 'sh', command: 'ls', deadline: NOW + 100 }])), NOW);
    expect(page.waiting[0]).not.toHaveProperty('ask');
  });

  const REPORTER = '33333333-3333-4333-8333-333333333333';
  const stored = (over: Record<string, unknown> = {}) => ({ machine: REPORTER, machineName: 'laptop', receivedAt: NOW - 20, id: 'aaaa1111-0000-4000-8000-000000000000', peer: PEER, peerName: 'thinkcentre', shell: 'sh', command: 'orch deploy', commandTruncated: false, state: 'held', deadline: NOW + 580, ts: NOW - 30, ...over });

  it('a notice row carries a valid ask; a malformed one is not shown and is counted (loud, never shown as a plain request)', () => {
    expect(requestsPage(daemonAnswer([], { notices: [stored({ ask })] }), NOW).notices[0]?.ask).toEqual(ask);
    const bad = requestsPage(daemonAnswer([], { notices: [stored({ ask: { times: 99999 } })] }), NOW);
    expect(bad.notices).toEqual([]);
    expect(bad.noticesError).toMatch(/1 request notice.*not shown/);
  });

  it('a remote waiting row (requests-list answer) carries the ask too', () => {
    const answer = { type: 'requests-list' as const, id: 'x', machine: { uuid: SELF, name: 'laptop' }, policyMode: 'admin' as const, now: NOW, chain: { ok: true as const }, pendingTotal: 0, allowedNow: 0, truncated: false, waiting: [{ id: 'aaaa1111-0000-4000-8000-000000000000', peer: PEER, shell: 'sh', command: 'orch deploy', since: NOW - 5, deadline: NOW + 100, ask }], pending: [] };
    const row = remoteRequestsPage(answer as never, NOW).waiting[0];
    expect(row?.ask).toEqual(ask);
    expect(row?.nextCommand).toBe('machine admin allow laptop --shell sh --times 3 -- "orch deploy"');
  });
});

// #321 WP8: the sentences of the history on the Requests page are at most 10 words; the whole sentence moves to the tooltip.
describe('history sentences of the Requests page (#321)', () => {
  const words = (s: string): number => s.trim().split(/\s+/).length;

  it('every sentence has at most 10 words, and a cut one is whole in the tooltip', () => {
    const page = requestsPage(
      daemonAnswer(
        lines([
          { ts: iso(-20), event: 'daemon-stopping', reason: 'command', holds: 1, running: 0 },
          { ts: iso(-10), event: 'request-notice-end', source: PEER, id: 'n1', outcome: 'allowed' },
          { ts: iso(-5), event: 'refused', source: PEER, reason: 'unknown-message' },
        ]),
      ),
      NOW,
    );
    for (const h of page.history) expect(words(h.text)).toBeLessThanOrEqual(10);
    const refused = page.history[0];
    expect(refused?.text).toContain(' ... ');
    expect(refused?.textTitle).toContain('update the machines (machine cli update)');
    expect(refused?.textTitle).toContain('unknown-message');
  });
});

// MACH-146: the pending (refused, never held) row keeps the stdin rule of the caller, so the Allow of the page signs an entry WITH the declaration.
describe('requestsPage: the stdin declaration of a refused row', () => {
  const decl = { format: 'json' as const, maxBytes: 65536, chars: ['letters', 'digits', 'space', 'json'] as InputDeclaration['chars'] };
  const SHA = 'b'.repeat(64);
  it('local page: built from the audit line, carried on the row and in its next command', () => {
    const page = requestsPage(daemonAnswer(lines([{ ...refusal(-60, 'task serve -p ab6b11a2 --stdio'), input: { bytes: 4, sha256: SHA }, inputDecl: decl }])), NOW);
    expect(page.pending[0]?.inputDecl).toEqual(decl);
    expect(page.pending[0]?.nextCommand).toBe('machine admin allow target --shell sh --stdin json --stdin-chars letters+digits+space+json -- "task serve -p ab6b11a2 --stdio"');
  });
  it('a refusal without payload leaves the row without declaration', () => {
    expect(requestsPage(daemonAnswer(lines([refusal(-60, 'df -h')])), NOW).pending[0]).not.toHaveProperty('inputDecl');
  });
  it('remote page: built from the requests-list group', () => {
    const page = remoteRequestsPage({ type: 'requests-list', id: 'x', machine: { uuid: SELF, name: 'laptop' }, policyMode: 'admin', now: NOW, chain: { ok: true }, pendingTotal: 1, allowedNow: 0, truncated: false, waiting: [], pending: [{ peer: PEER, peerName: 'thinkcentre', shell: 'sh', command: 'ls', count: 105, firstSeen: NOW - 600, lastSeen: NOW - 1, reason: 'not-listed', inputDecl: decl }] }, NOW);
    expect(page.pending[0]?.inputDecl).toEqual(decl);
    expect(page.pending[0]?.nextCommand).toContain('--stdin json');
  });
});

describe('old refusals (decision 212)', () => {
  const DAY = 86_400;
  const audit = lines([refusal(-3 * DAY, 'old-command'), refusal(-60, 'df -h')]);
  const reported = (command: string, age: number) => ({ id: `n${command}`, machine: PEER, machineName: 'thinkcentre', peerName: 'laptop', peer: SELF, shell: 'sh', command, commandTruncated: false, state: 'refused', deadline: null, ts: NOW - age, receivedAt: NOW - age });

  it('marks them and leaves them out of the count, for the local rows and the reported ones', () => {
    const page = requestsPage(daemonAnswer(audit, { notices: [reported('old-notice', 2 * DAY), reported('new-notice', 60)] }), NOW);
    expect(page.pending.map((p) => [p.command, p.old === true])).toEqual([['df -h', false], ['old-command', true]]);
    expect(page.notices.map((n) => [n.command, n.old === true])).toEqual([['old-notice', true], ['new-notice', false]]);
    expect(page.count).toBe(2);
    expect(page.refusedKeepDays).toBe(1);
  });

  it('follows the number of days of this machine', () => {
    const page = requestsPage(daemonAnswer(audit), NOW, undefined, 7);
    expect(page.pending.some((p) => p.old === true)).toBe(false);
    expect(page.count).toBe(2);
    expect(page.refusedKeepDays).toBe(7);
  });

  it('judges the refusals of a peer on the clock of this machine', () => {
    const summary = summarizeRequests(audit, { now: NOW, isAllowed: () => false });
    const page = remoteRequestsPage({ type: 'requests-list', id: 'x', machine: { uuid: SELF, name: 'laptop' }, policyMode: 'admin', now: NOW, chain: { ok: true }, pendingTotal: 2, allowedNow: 0, truncated: false, waiting: [], pending: summary.pending }, NOW);
    expect(page.pending.map((p) => p.old === true)).toEqual([false, true]);
    expect(page.count).toBe(1);
  });
});
