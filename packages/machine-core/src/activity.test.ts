import { describe, expect, it } from 'vitest';
import { appendAudit, GENESIS_HASH } from './audit.js';
import type { Json } from './canonical.js';
import { ACTIVITY_DEFAULT_LIMIT, ACTIVITY_MAX_LIMIT, ActivityRangeError, buildActivity, parseActivityQuery, type ActivityFilter } from './activity.js';
import type { RunLogEntry } from './runLog.js';

// The Activity timeline: the outgoing run log and the audit log of THIS machine in one list, newest first, filtered and paginated. Pure.

const SELF = { name: 'laptop', uuid: '11111111-1111-4111-8111-111111111111' };
const DESK = { name: 'desk', uuid: '22222222-2222-4222-8222-222222222222' };
const NAS = { name: 'nas', uuid: '33333333-3333-4333-8333-333333333333' };
const T0 = Date.UTC(2026, 10, 21, 12, 0, 0);
const iso = (offsetSeconds: number) => new Date(T0 + offsetSeconds * 1000).toISOString();

function sent(at: number, over: Partial<RunLogEntry> = {}): RunLogEntry {
  return { v: 1, ts: iso(at), runId: `run-${at}`, from: SELF, to: DESK, shell: 'sh', command: 'ls', truncated: false, waitMode: 'default', onRefusal: 'wait', waitSeconds: 600, waitedSeconds: 0, outcome: 'ran', exitCode: 0, durationMs: 100, ...over };
}

function auditLog(entries: Array<Record<string, Json>>): string[] {
  const lines: string[] = [];
  let prev = GENESIS_HASH;
  entries.forEach((entry, seq) => {
    const r = appendAudit({ prevHash: prev, seq, entry });
    lines.push(r.line);
    prev = r.hash;
  });
  return lines;
}

const accepted = (at: number, source: string, id: string, command = 'whoami'): Record<string, Json> => ({ ts: iso(at), event: 'accepted', source, id, shell: 'sh', command });
const completed = (at: number, id: string, exitCode: number | null = 0): Record<string, Json> => ({ ts: iso(at), event: 'completed', id, exitCode, timedOut: false, truncated: false, durationMs: 50 });
const refusedEntry = (at: number, source: string, reason = 'not-listed', command = 'rm x'): Record<string, Json> => ({ ts: iso(at), event: 'refused', source, reason, id: `r-${at}`, shell: 'sh', command });

const names: Record<string, string> = { [DESK.uuid]: 'desk', [NAS.uuid]: 'nas' };
/** The run log as the reader hands it over: lines in the order they were appended (end of the run), newest first. */
const sentLinesOf = (entries: RunLogEntry[]): string[] =>
  [...entries].sort((a, b) => Date.parse(a.ts) + a.durationMs - (Date.parse(b.ts) + b.durationMs)).map((e) => JSON.stringify(e)).reverse();
const sourcesOf = (input: { sent?: RunLogEntry[]; audit?: Array<Record<string, Json>>; auditLines?: string[] }) => ({
  sentLines: () => sentLinesOf(input.sent ?? []),
  auditLines: () => [...(input.auditLines ?? auditLog(input.audit ?? []))].reverse(),
});
const run = (input: { sent?: RunLogEntry[]; audit?: Array<Record<string, Json>> }, filter: ActivityFilter = {}) =>
  buildActivity({ self: SELF, sources: sourcesOf(input), nameOf: (uuid) => names[uuid], filter });

describe('the merged timeline', () => {
  it('puts sent and received runs in one list, newest first, with from and to on every row', () => {
    const page = run({ sent: [sent(10), sent(30)], audit: [accepted(20, NAS.uuid, 'a1'), completed(21, 'a1', 3)] });
    expect(page.items.map((e) => [e.direction, e.from.name, e.to.name, e.outcome])).toEqual([
      ['sent', 'laptop', 'desk', 'ran'],
      ['received', 'nas', 'laptop', 'ran'],
      ['sent', 'laptop', 'desk', 'ran'],
    ]);
    expect(page.items[1]).toMatchObject({ exitCode: 3, command: 'whoami', shell: 'sh', ts: iso(20), from: { uuid: NAS.uuid } });
    expect(page.counts).toEqual({ sent: 2, received: 1 });
    expect(page.total).toBe(3);
  });

  it('shows what became of a received command: ran, error, unfinished, refused, denied', () => {
    const page = run({
      audit: [
        accepted(1, DESK.uuid, 'ok'), completed(2, 'ok'),
        accepted(3, DESK.uuid, 'cut'),
        { ts: iso(5), event: 'accepted', source: DESK.uuid, id: 'bad', shell: 'sh', command: 'x' }, { ts: iso(6), event: 'failed', id: 'bad', error: 'spawn failed' },
        refusedEntry(7, DESK.uuid),
        refusedEntry(8, DESK.uuid, 'denied'),
      ],
    });
    expect(page.items.map((e) => e.outcome)).toEqual(['denied', 'refused', 'error', 'unfinished', 'ran']);
    expect(page.items.find((e) => e.outcome === 'refused')).toMatchObject({ reason: 'not-listed', command: 'rm x' });
  });

  it('shows the end of a message to an actor (no completed line: actor-done, actor-blocked) with its log index', () => {
    const toActor = (at: number, id: string, index: number): Record<string, Json> => ({ ...accepted(at, DESK.uuid, id, `task ${id}`), actor: 'task', via: 'ordered-log', index });
    const end = (at: number, id: string, result: string): Record<string, Json> => ({ ts: iso(at), event: 'actor-done', id, actor: 'task', result });
    const blocked = (at: number, id: string): Record<string, Json> => ({ ts: iso(at), event: 'actor-blocked', id, actor: 'task', code: 'failed' });
    const page = run({
      audit: [
        toActor(1, 'a', 11), end(2, 'a', 'applied'),
        toActor(3, 'r', 12), end(4, 'r', 'refused'),
        toActor(5, 'i', 13), end(6, 'i', 'ignored'),
        toActor(7, 's', 14), blocked(8, 's'), end(9, 's', 'skipped'),
        toActor(10, 'l', 15), end(11, 'l', 'lost'),
        toActor(12, 'f', 16), blocked(13, 'f'),
        toActor(14, 'y', 17), blocked(15, 'y'), end(16, 'y', 'applied'),
        toActor(17, 'w', 18),
      ],
    });
    const seen = page.items.map((e) => [e.index, e.outcome, e.reason ?? e.cause]).reverse();
    expect(seen).toEqual([[11, 'ran', undefined], [12, 'refused', 'actor'], [13, 'refused', 'ignored'], [14, 'refused', 'skipped'], [15, 'error', 'attachment-lost'], [16, 'error', 'actor blocked: failed'], [17, 'ran', undefined], [18, 'unfinished', undefined]]);
    expect(page.items.at(-1)).toMatchObject({ actor: 'task', command: 'task a' });
    expect(page.items.at(-1)?.exitCode).toBeUndefined();
  });

  it('a denied received request carries the owner text of the Deny as its cause (printable, bounded); a control character of an edited log line is replaced, never shown', () => {
    const page = run({
      audit: [
        { ...refusedEntry(8, DESK.uuid, 'denied'), note: 'not today' },
        { ...refusedEntry(9, DESK.uuid, 'denied', 'ls'), note: 'bad\u001b[31mtext' },
        refusedEntry(10, DESK.uuid, 'denied', 'pwd'),
      ],
    });
    const byCommand = (c: string) => page.items.find((e) => e.command === c);
    expect(byCommand('rm x')).toMatchObject({ outcome: 'denied', cause: 'not today' });
    expect(byCommand('ls')?.cause).toBe('bad?[31mtext');
    expect(byCommand('pwd')?.cause).toBeUndefined();
  });

  it('leaves out what is not a command: sessions, documents, holds', () => {
    const page = run({ audit: [{ ts: iso(1), event: 'daemon-started' }, { ts: iso(2), event: 'session-closed', source: DESK.uuid, reason: 'peer-revoked' }, { ts: iso(3), event: 'held', source: DESK.uuid, id: 'h', shell: 'sh', command: 'x', deadline: 99999999999 }] });
    expect(page.items).toEqual([]);
  });

  it('reports a broken audit chain and still lists what is readable, flagged unverified', () => {
    const lines = auditLog([accepted(1, DESK.uuid, 'a'), completed(2, 'a'), accepted(3, DESK.uuid, 'b'), completed(4, 'b')]);
    lines[1] = lines[1]?.replace('"exitCode":0', '"exitCode":9') as string;
    const page = buildActivity({ self: SELF, sources: sourcesOf({ auditLines: lines }), nameOf: () => undefined, filter: {} });
    expect(page.chain).toMatchObject({ ok: false, line: 2, scope: 'window' });
    expect(page.items.some((e) => !e.verified)).toBe(true);
    expect(page.items.some((e) => e.verified)).toBe(true);
  });

  it('is empty, not an error, when there is nothing yet', () => {
    expect(run({})).toMatchObject({ items: [], total: 0, counts: { sent: 0, received: 0 }, hasMore: false });
  });

  it('lists the other machines it saw, for a filter choice', () => {
    expect(run({ sent: [sent(1, { to: NAS })], audit: [accepted(2, DESK.uuid, 'a')] }).machines).toEqual(['desk', 'nas']);
  });
});

describe('filters', () => {
  const data = () => ({
    sent: [sent(10), sent(20, { to: NAS, outcome: 'refused', reason: 'not-listed', command: 'df -h' }), sent(30, { outcome: 'denied', reason: 'denied', command: 'reboot' })],
    audit: [accepted(15, NAS.uuid, 'a1', 'uname'), completed(16, 'a1'), refusedEntry(25, DESK.uuid)],
  });

  it('by direction', () => {
    expect(run(data(), { direction: 'sent' }).items.every((e) => e.direction === 'sent')).toBe(true);
    expect(run(data(), { direction: 'received' }).total).toBe(2);
  });

  it('by machine: the other side, by name (any case) or by uuid prefix, for both directions', () => {
    expect(run(data(), { machine: 'NAS' }).items.map((e) => e.direction)).toEqual(['sent', 'received']);
    expect(run(data(), { machine: '2222' }).total).toBe(3);
    expect(run(data(), { machine: 'nobody' }).total).toBe(0);
  });

  it('by outcome', () => {
    expect(run(data(), { outcome: 'denied' }).items.map((e) => e.command)).toEqual(['reboot']);
    expect(run(data(), { outcome: 'ran' }).total).toBe(2);
  });

  it('by time range, both ends inclusive, in epoch milliseconds', () => {
    const page = run(data(), { sinceMs: T0 + 15_000, untilMs: T0 + 25_000 });
    expect(page.items.map((e) => e.ts)).toEqual([iso(25), iso(20), iso(15)]);
  });

  it('by text: command, machine, shell or outcome, any case', () => {
    expect(run(data(), { text: 'DF -H' }).total).toBe(1);
    expect(run(data(), { text: 'reboot' }).items[0]?.outcome).toBe('denied');
    expect(run(data(), { text: 'not-listed' }).total).toBe(2);
  });

  it('combines the filters (and), and the counts follow the filters', () => {
    const page = run(data(), { direction: 'sent', machine: 'desk', outcome: 'ran' });
    expect(page.total).toBe(1);
    expect(page.counts).toEqual({ sent: 1, received: 0 });
  });
});

describe('pagination', () => {
  const many = Array.from({ length: 25 }, (_, i) => sent(i));

  it('defaults to a page of 50, newest first', () => {
    expect(ACTIVITY_DEFAULT_LIMIT).toBe(50);
    expect(run({ sent: many }).items).toHaveLength(25);
  });

  it('cuts a page with limit and offset and says whether more follow', () => {
    const first = run({ sent: many }, { limit: 10 });
    expect(first).toMatchObject({ total: 25, offset: 0, limit: 10, hasMore: true, nextOffset: 10 });
    expect(first.items[0]?.ts).toBe(iso(24));
    const last = run({ sent: many }, { limit: 10, offset: 20 });
    expect(last.items).toHaveLength(5);
    expect(last).toMatchObject({ hasMore: false });
    expect(last.nextOffset).toBeUndefined();
  });

  it('refuses an offset past the last entry, naming the last page (nothing is guessed)', () => {
    expect(() => run({ sent: many }, { offset: 99 })).toThrow(ActivityRangeError);
    expect(() => run({ sent: many }, { limit: 10, offset: 30, page: 4 })).toThrow(/page 4 is beyond the last page \(3\)/);
    expect(run({}, { offset: 0 }).items).toEqual([]);
  });

  it('refuses a limit or offset that is not a whole number in range, naming the bound', () => {
    expect(() => run({}, { limit: 0 })).toThrow(/limit.*1.*500/);
    expect(() => run({}, { limit: ACTIVITY_MAX_LIMIT + 1 })).toThrow(/limit/);
    expect(() => run({}, { offset: -1 })).toThrow(/offset/);
    expect(() => run({}, { limit: 1.5 })).toThrow(/limit/);
  });
});

describe('what is shown', () => {
  it('reduces every text to printable ASCII, so an old or edited log cannot drive a terminal or a page', () => {
    const page = run({ sent: [sent(1, { command: 'echo \u001b[31mred\ncaf\u00e9' })] });
    expect(page.items[0]?.command).toBe('echo ?[31mred?caf?');
  });
});

describe('parseActivityQuery (the flags of `machine log` and the query of the Activity page)', () => {
  const NOW = Date.UTC(2026, 10, 21, 12, 0, 0);

  it('turns page and pageSize (25, 50, 100) into a limit and an offset', () => {
    expect(parseActivityQuery({ page: '3', pageSize: '50' }, NOW)).toEqual({ limit: 50, offset: 100, page: 3 });
    expect(parseActivityQuery({ page: '2' }, NOW)).toEqual({ limit: 25, offset: 25, page: 2 });
    expect(parseActivityQuery({ pageSize: '100' }, NOW)).toEqual({ limit: 100, offset: 0, page: 1 });
  });

  it('reads every field, and treats an empty text as not set (a page sends empty fields)', () => {
    expect(parseActivityQuery({ direction: 'sent', machine: 'desk', outcome: 'refused', since: '2h', text: 'ls', limit: '20', offset: '40' }, NOW)).toEqual({ direction: 'sent', machine: 'desk', outcome: 'refused', sinceMs: NOW - 2 * 3_600_000, text: 'ls', limit: 20, offset: 40 });
    expect(parseActivityQuery({ direction: '', machine: '', outcome: '', since: '', text: '', limit: '', offset: '', page: '', pageSize: '' }, NOW)).toEqual({});
  });

  it('reads a duration in minutes, hours or days, and a local date or date and time', () => {
    expect(parseActivityQuery({ since: '30m' }, NOW).sinceMs).toBe(NOW - 30 * 60_000);
    expect(parseActivityQuery({ since: '7d' }, NOW).sinceMs).toBe(NOW - 7 * 86_400_000);
    expect(parseActivityQuery({ since: '2026-11-20' }, NOW).sinceMs).toBe(new Date(2026, 10, 20, 0, 0, 0).getTime());
    expect(parseActivityQuery({ since: '2026-11-20 21:30' }, NOW).sinceMs).toBe(new Date(2026, 10, 20, 21, 30, 0).getTime());
  });

  it.each([
    [{ direction: 'out' }, /direction.*sent.*received/s],
    [{ outcome: 'done' }, /outcome.*ran.*refused/s],
    [{ since: 'yesterday' }, /since.*30m.*2026-11-20/s],
    [{ since: '0m' }, /since.*at least 1/],
    [{ since: '2026-13-40' }, /since/],
    [{ limit: '0' }, /limit.*1.*500/s],
    [{ limit: 'ten' }, /limit/],
    [{ offset: '-1' }, /offset/],
    [{ machine: 'x'.repeat(101) }, /machine.*100/],
    [{ pageSize: '30' }, /pageSize.*25, 50 or 100/],
    [{ pageSize: '500' }, /pageSize.*25, 50 or 100/],
    [{ page: '0' }, /page.*at least 1/],
    [{ page: 'two' }, /page/],
    [{ page: '2', offset: '10' }, /page.*offset.*contradict/],
    [{ pageSize: '25', limit: '10' }, /pageSize.*limit.*contradict/],
  ])('refuses %j naming the field and what is accepted', (query, message) => {
    expect(() => parseActivityQuery(query, NOW)).toThrow(message);
  });
});

describe('a failed admin action in the timeline (decision 125)', () => {
  const failed = (at: number, over: Record<string, Json> = {}): Record<string, Json> => ({ ts: iso(at), event: 'admin-action-failed', action: 'allow', via: 'page', reported: true, stage: 'derive', reason: 'not-signable', message: 'token 2 is not a valid fixed word', target: DESK.uuid, targetName: 'desk', shell: 'sh', command: 'git <name>', ...over });

  it('is one row of its own, from this machine to the machine the action was about, with the command, the cause and the one-line summary', () => {
    const page = run({ audit: [accepted(1, NAS.uuid, 'a1'), completed(2, 'a1'), failed(5)] });
    expect(page.items.map((e) => e.outcome)).toEqual(['admin-failed', 'ran']);
    expect(page.items[0]).toMatchObject({ direction: 'received', from: { uuid: SELF.uuid, name: 'laptop' }, to: { uuid: DESK.uuid, name: 'desk' }, shell: 'sh', command: 'git <name>', reason: 'not-signable', cause: 'token 2 is not a valid fixed word', verified: true });
    expect(page.items[0]?.summary).toBe('Allow on desk failed at derive: sh "git <name>": token 2 is not a valid fixed word [not-signable] (reported by the page)');
  });

  it('names the action in the command column when the action has no command', () => {
    const page = run({ audit: [failed(5, { action: 'revoke', command: null as unknown as string, shell: null as unknown as string })] });
    expect(page.items[0]?.command).toBe('Revoke');
  });

  it('is counted as a received row, and a filter on its outcome finds it', () => {
    const page = run({ audit: [failed(5), accepted(6, NAS.uuid, 'a1'), completed(7, 'a1')] }, { outcome: 'admin-failed' });
    expect(page.items).toHaveLength(1);
    expect(page.counts).toEqual({ sent: 0, received: 1 });
  });

  it('accepts admin-failed as an outcome filter of the query', () => {
    expect(parseActivityQuery({ outcome: 'admin-failed' }, T0).outcome).toBe('admin-failed');
  });
});

describe('a signed policy in the timeline (MACH-149)', () => {
  const signed = (at: number, over: Record<string, Json> = {}): Record<string, Json> => ({ ts: iso(at), event: 'admin-policy-signed', via: 'cli', target: DESK.uuid, targetName: 'desk', version: 7, baseVersion: 6, added: 2, removed: 1, lifetimes: 'permanent 2', delivery: 'acknowledged', ...over });

  it('is one row of its own, from this machine to the target, with the version as the command and the one-line summary', () => {
    const page = run({ audit: [accepted(1, NAS.uuid, 'a1'), completed(2, 'a1'), signed(5)] });
    expect(page.items.map((e) => e.outcome)).toEqual(['policy-signed', 'ran']);
    expect(page.items[0]).toMatchObject({ direction: 'received', from: { uuid: SELF.uuid, name: 'laptop' }, to: { uuid: DESK.uuid, name: 'desk' }, command: 'policy v7', reason: 'acknowledged', verified: true });
    expect(page.items[0]?.summary).toBe('Policy v7 signed from the cli for desk: +2 -1 (permanent 2); acknowledged by the target');
  });

  it('carries the cause of a failed or offline delivery', () => {
    const page = run({ audit: [signed(5, { delivery: 'failed', cause: 'relay refused' })] });
    expect(page.items[0]).toMatchObject({ outcome: 'policy-signed', cause: 'relay refused' });
  });

  it('is counted as a received row and found by its outcome filter', () => {
    const page = run({ audit: [signed(5), accepted(6, NAS.uuid, 'a1'), completed(7, 'a1')] }, { outcome: 'policy-signed' });
    expect(page.items).toHaveLength(1);
    expect(page.counts).toEqual({ sent: 0, received: 1 });
    expect(parseActivityQuery({ outcome: 'policy-signed' }, T0).outcome).toBe('policy-signed');
  });
});
