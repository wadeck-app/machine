import { describe, expect, it } from 'vitest';
import type { InputDeclaration } from './inputDeclaration.js';
import {
  MAX_NOTICES,
  MAX_NOTICE_AGE_SECONDS,
  MAX_NOTICE_FRAME_BYTES,
  applyNotice,
  buildRequestNotice,
  buildRequestNoticeEnd,
  dismissNotices,
  endNotice,
  expiredNotices,
  isNoticeExpired,
  parseRequestNotice,
  parseRequestNoticeEnd,
  visibleNotices,
  type StoredNotice,
} from './requestNotice.js';

const ID = '3f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const PEER = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const SENDER = '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d';
const NOW = 1_800_000_000;

const held = () => buildRequestNotice({ id: ID, peer: PEER, peerName: 'agent-box', shell: 'sh', command: 'systemctl restart nginx', state: 'held', deadline: NOW + 600, now: NOW });

describe('request-notice frame', () => {
  it('builds a small frame and parses it back', () => {
    const frame = held();
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThan(MAX_NOTICE_FRAME_BYTES);
    expect(parseRequestNotice(frame)).toEqual({ ok: true, notice: frame });
  });

  it('carries the ask of the caller (held notices) and refuses an invalid one, naming the field', () => {
    const frame = buildRequestNotice({ id: ID, peer: PEER, peerName: 'agent-box', shell: 'sh', command: 'ls', state: 'held', deadline: NOW + 600, now: NOW, ask: { times: 2, why: 'rerun' } });
    expect(parseRequestNotice(frame)).toEqual({ ok: true, notice: frame });
    expect(parseRequestNotice({ ...frame, ask: { times: 0 } })).toMatchObject({ ok: false, message: expect.stringContaining('ask') });
    expect(parseRequestNotice({ ...frame, ask: { colour: 'red' } })).toMatchObject({ ok: false });
  });

  it('a refused request has no deadline', () => {
    const frame = buildRequestNotice({ id: ID, peer: PEER, peerName: 'agent-box', shell: 'sh', command: 'ls', state: 'refused', deadline: null, now: NOW });
    expect(parseRequestNotice(frame)).toMatchObject({ ok: true });
  });

  it('refuses unknown fields, a bad state, control and non-ASCII characters in the command, and an oversized frame, naming the field', () => {
    const base = held() as unknown as Record<string, unknown>;
    const bad = (patch: Record<string, unknown>) => parseRequestNotice({ ...base, ...patch });
    expect(bad({ extra: 1 })).toMatchObject({ ok: false, message: expect.stringContaining('unknown field "extra"') });
    expect(bad({ state: 'weird' })).toMatchObject({ ok: false, message: expect.stringContaining('state') });
    expect(bad({ command: 'echo \u001b[31mred' })).toMatchObject({ ok: false, message: expect.stringContaining('command') });
    expect(bad({ command: 'café' })).toMatchObject({ ok: false });
    expect(bad({ command: 'x'.repeat(5000) })).toMatchObject({ ok: false });
    expect(bad({ id: 'not-a-uuid' })).toMatchObject({ ok: false, message: expect.stringContaining('id') });
    expect(bad({ peerName: 'a b\nc' })).toMatchObject({ ok: false, message: expect.stringContaining('peerName') });
    expect(bad({ shell: 'zsh' })).toMatchObject({ ok: false, message: expect.stringContaining('shell') });
    expect(bad({ state: 'held', deadline: null })).toMatchObject({ ok: false, message: expect.stringContaining('deadline') });
    expect(parseRequestNotice('nope')).toMatchObject({ ok: false });
  });

  it('truncates a command that would not fit and says so with a flag', () => {
    const frame = buildRequestNotice({ id: ID, peer: PEER, peerName: 'a', shell: 'sh', command: `${'x'.repeat(2048)}y`, state: 'held', deadline: NOW + 1, now: NOW });
    expect(frame.commandTruncated).toBe(true);
    expect(frame.command.length).toBe(2048);
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThan(MAX_NOTICE_FRAME_BYTES);
  });

  it('the end frame names the request and a known outcome', () => {
    const end = buildRequestNoticeEnd({ id: ID, outcome: 'allowed', now: NOW });
    expect(parseRequestNoticeEnd(end)).toMatchObject({ ok: true, end });
    expect(parseRequestNoticeEnd({ ...end, outcome: 'maybe' })).toMatchObject({ ok: false });
    expect(parseRequestNoticeEnd({ ...end, command: 'x' })).toMatchObject({ ok: false });
  });
});

describe('notices store logic', () => {
  const stored = (n: number, receivedAt: number): StoredNotice => {
    const { type: _type, ...rest } = held();
    return { ...rest, machine: SENDER, machineName: 'thinkcentre', receivedAt, id: `3f1c2d3e-4a5b-4c6d-8e7f-${String(n).padStart(12, '0')}` };
  };

  it('upserts by (machine, id)', () => {
    const first = applyNotice([], stored(1, NOW), NOW);
    const again = applyNotice(first, { ...stored(1, NOW + 5), command: 'changed' }, NOW + 5);
    expect(again).toHaveLength(1);
    expect(again[0]?.command).toBe('changed');
  });

  it('keeps the 200 newest and drops entries older than 7 days', () => {
    let list: StoredNotice[] = [];
    for (let i = 0; i < MAX_NOTICES + 5; i++) {
      list = applyNotice(list, stored(i, NOW + i), NOW + i);
    }
    expect(list).toHaveLength(MAX_NOTICES);
    expect(list.some((n) => n.id.endsWith('000000000000'))).toBe(false);
    const later = NOW + MAX_NOTICE_AGE_SECONDS + 1000;
    expect(applyNotice(list, stored(999, later), later)).toHaveLength(1);
  });

  it('endNotice removes the matching one only', () => {
    const list = applyNotice(applyNotice([], stored(1, NOW), NOW), stored(2, NOW), NOW);
    const next = endNotice(list, SENDER, stored(1, NOW).id);
    expect(next.map((n) => n.id)).toEqual([stored(2, NOW).id]);
    expect(endNotice(list, PEER, stored(1, NOW).id)).toHaveLength(2);
  });

  it('visibleNotices hides a held notice whose deadline passed, newest first', () => {
    const live = stored(1, NOW);
    const stale = { ...stored(2, NOW + 1), deadline: NOW + 10 };
    expect(visibleNotices([live, stale], NOW + 100).map((n) => n.id)).toEqual([live.id]);
    const refused = { ...stored(3, NOW + 2), state: 'refused' as const, deadline: null };
    expect(visibleNotices([live, refused], NOW + 100).map((n) => n.id)).toEqual([refused.id, live.id]);
  });
});

describe('expired and dismissed notices', () => {
  const stored = (n: number, receivedAt: number): StoredNotice => {
    const { type: _type, ...rest } = held();
    return { ...rest, machine: SENDER, machineName: 'thinkcentre', receivedAt, id: `3f1c2d3e-4a5b-4c6d-8e7f-${String(n).padStart(12, '0')}` };
  };
  const refusedAt = (n: number): StoredNotice => ({ ...stored(n, NOW + n), state: 'refused' as const, deadline: null });

  it('a held notice is expired at its deadline (no end frame needed); a refused one never is', () => {
    const h = stored(1, NOW);
    expect(isNoticeExpired(h, (h.deadline as number) - 1)).toBe(false);
    expect(isNoticeExpired(h, h.deadline as number)).toBe(true);
    expect(isNoticeExpired(refusedAt(2), NOW + 10_000_000)).toBe(false);
  });

  it('expiredNotices lists the held notices past their deadline, newest first, and visibleNotices stays the live view', () => {
    const live = stored(1, NOW);
    const stale1 = { ...stored(2, NOW + 1), deadline: NOW + 10 };
    const stale2 = { ...stored(3, NOW + 2), deadline: NOW + 20 };
    expect(expiredNotices([live, stale1, stale2, refusedAt(4)], NOW + 100).map((n) => n.id)).toEqual([stale2.id, stale1.id]);
    expect(visibleNotices([live, stale1, stale2], NOW + 100).map((n) => n.id)).toEqual([live.id]);
  });

  it('dismisses one expired notice by machine and id and keeps the others', () => {
    const live = stored(1, NOW);
    const stale = { ...stored(2, NOW + 1), deadline: NOW + 10 };
    const r = dismissNotices([live, stale], { machine: SENDER, id: stale.id }, NOW + 100);
    expect(r).toMatchObject({ ok: true });
    expect((r as { list: StoredNotice[] }).list.map((n) => n.id)).toEqual([live.id]);
    expect((r as { removed: StoredNotice[] }).removed.map((n) => n.id)).toEqual([stale.id]);
  });

  it('dismisses a refused notice (it has no end by design)', () => {
    const r = dismissNotices([refusedAt(3)], { machine: SENDER, id: refusedAt(3).id }, NOW + 100);
    expect(r).toMatchObject({ ok: true, list: [] });
  });

  it('refuses to dismiss a live held notice and says to deny it or wait', () => {
    const live = stored(1, NOW);
    const r = dismissNotices([live], { machine: SENDER, id: live.id }, NOW + 1);
    expect(r).toMatchObject({ ok: false, reason: 'live', message: expect.stringMatching(/Deny|wait/) });
  });

  it('refuses an unknown id or a machine that did not report it, with a message that says what to do', () => {
    const live = stored(1, NOW);
    expect(dismissNotices([live], { machine: SENDER, id: ID }, NOW)).toMatchObject({ ok: false, reason: 'unknown', message: expect.stringMatching(/reload|already/i) });
    expect(dismissNotices([live], { machine: PEER, id: live.id }, NOW)).toMatchObject({ ok: false, reason: 'unknown' });
  });

  it('clears every expired notice at once and nothing else; refuses when there is none', () => {
    const live = stored(1, NOW);
    const a = { ...stored(2, NOW + 1), deadline: NOW + 10 };
    const b = { ...stored(3, NOW + 2), deadline: NOW + 20 };
    const r = dismissNotices([live, a, b, refusedAt(4)], { expired: true }, NOW + 100);
    expect(r).toMatchObject({ ok: true });
    expect((r as { list: StoredNotice[] }).list.map((n) => n.id)).toEqual([live.id, refusedAt(4).id]);
    expect((r as { removed: StoredNotice[] }).removed).toHaveLength(2);
    expect(dismissNotices([live], { expired: true }, NOW)).toMatchObject({ ok: false, reason: 'none', message: expect.stringContaining('no expired') });
  });
});

describe('request-notice frame: the stdin declaration of the caller (queue-owner report, 2026-12-05)', () => {
  const DECL: InputDeclaration = { format: 'text', maxBytes: 16384, chars: ['letters', 'digits', 'slash', 'plus', 'equal'] };
  it('carries the rule the caller declared for stdin, so the Allow of the page can write it into the entry, and refuses an invalid one naming the field', () => {
    const frame = buildRequestNotice({ id: ID, peer: PEER, peerName: 'agent-box', shell: 'sh', command: 'base64 -d | tar xzf -', state: 'held', deadline: NOW + 600, now: NOW, inputDecl: DECL });
    expect(frame.inputDecl).toEqual(DECL);
    expect(parseRequestNotice(frame)).toEqual({ ok: true, notice: frame });
    expect(parseRequestNotice({ ...frame, inputDecl: { format: 'text', maxBytes: 1, chars: ['nope'] } })).toMatchObject({ ok: false, message: expect.stringContaining('inputDecl') });
  });
  it('a notice without one has no key', () => {
    expect(held()).not.toHaveProperty('inputDecl');
  });
});

describe('request-notice frame size with the largest stdin declaration', () => {
  it('stays under the frame cap with a 2048-character command, the longest ask and every character name', async () => {
    const { INPUT_CHAR_NAMES } = await import('./inputDeclaration.js');
    const names = INPUT_CHAR_NAMES.filter((n) => n !== 'utf8-text') as unknown as string[];
    const frame = buildRequestNotice({ id: ID, peer: PEER, peerName: 'agent-box-agent-box-agent-box-ab', shell: 'sh', command: 'x'.repeat(2048), state: 'held', deadline: NOW + 600, now: NOW, ask: { times: 5, why: 'w'.repeat(200) }, inputDecl: { format: 'json', maxBytes: 524288, chars: [...names] as never } });
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThan(MAX_NOTICE_FRAME_BYTES);
    expect(parseRequestNotice(frame)).toMatchObject({ ok: true });
  });
});

describe('request-notice-end frame: why the target refused it after all (user screenshot 124, 2026-12-05)', () => {
  const failure = { reason: 'input-not-allowed', message: 'this command is allowed without an input: its entry declares none' };
  it('carries the reason and the message of the refusal, and parses them back', () => {
    const frame = buildRequestNoticeEnd({ id: ID, outcome: 'refused', now: NOW, failure });
    expect(frame).toMatchObject({ outcome: 'refused', reason: failure.reason, message: failure.message });
    expect(parseRequestNoticeEnd(frame)).toEqual({ ok: true, end: frame });
  });
  it('without a failure there are no extra keys (an older recipient keeps reading it)', () => {
    expect(Object.keys(buildRequestNoticeEnd({ id: ID, outcome: 'allowed', now: NOW })).sort()).toEqual(['id', 'outcome', 'ts', 'type']);
  });
  it('refuses a reason without a message, or texts that are not text, naming the field', () => {
    const frame = buildRequestNoticeEnd({ id: ID, outcome: 'refused', now: NOW, failure });
    const { message: _m, ...onlyReason } = frame;
    expect(parseRequestNoticeEnd(onlyReason)).toMatchObject({ ok: false, message: expect.stringContaining('message') });
    expect(parseRequestNoticeEnd({ ...frame, reason: 5 })).toMatchObject({ ok: false, message: expect.stringContaining('reason') });
  });
});
