import { describe, expect, it } from 'vitest';
import { appendAudit, GENESIS_HASH } from './audit.js';
import type { Json } from './canonical.js';
import { buildActivity } from './activity.js';
import { explainHistory } from './explainHistory.js';
import { buildRequestsListAnswer, parseRequestsListAnswer } from './requestsList.js';
import { layoutHistory, layoutRequests, type RequestsLayoutInput } from './requestsLayout.js';
import { buildRequestNotice } from './requestNotice.js';
import type { ReadNotice } from './aliasReading.js';
import { summarizeRequests, type PendingGroup, type WaitingRequest } from './requests.js';

// Where a command alias shows in the history, the activity, the lists of other machines and the renewal lines: the user must understand its VALUE (#379 part 2).
// The audit `accepted` line already holds `expanded` and `aliases` (peerService); notices and renewals are expanded at read time by the reader, never stored.

const PEER = '11111111-1111-4111-8111-111111111111';
const SELF = { name: 'laptop', uuid: '22222222-2222-4222-8222-222222222222' };
const T0 = Date.UTC(2026, 10, 20, 12, 0, 0) / 1000;
const NOW = 1_800_000_000;
const iso = (n: number) => new Date((T0 + n) * 1000).toISOString();
const log = (entries: Array<Record<string, Json>>): string[] => {
  const lines: string[] = [];
  let prev = GENESIS_HASH;
  entries.forEach((e, seq) => {
    const r = appendAudit({ prevHash: prev, seq, entry: e });
    lines.push(r.line);
    prev = r.hash;
  });
  return lines;
};
const accepted: Record<string, Json> = { ts: iso(0), event: 'accepted', source: PEER, id: 'a1', shell: 'sh', command: '<@say> world', expanded: 'echo hello world', aliases: ['say'] };
const done: Record<string, Json> = { ts: iso(1), event: 'completed', id: 'a1', exitCode: 0, timedOut: false, truncated: false, durationMs: 50 };

describe('history: the accepted line already holds the expansion', () => {
  const summary = summarizeRequests(log([accepted, done]), { now: T0 + 10, isAllowed: () => false, nameOf: () => 'desk' });
  const row = summary.history[0];

  it('the entry carries `expanded` and `aliases`; a run without alias carries neither', () => {
    expect(row).toMatchObject({ command: '<@say> world', expanded: 'echo hello world', aliases: ['say'] });
    const plain = summarizeRequests(log([{ ts: iso(0), event: 'accepted', source: PEER, id: 'a1', shell: 'sh', command: 'ls' }]), { now: T0 + 10, isAllowed: () => false });
    expect('expanded' in (plain.history[0] as object)).toBe(false);
    expect('aliases' in (plain.history[0] as object)).toBe(false);
  });

  it('the sentence says `= <expanded>` after the command', () => {
    expect(explainHistory(row as never).text).toBe('sh "<@say> world" = echo hello world -> exit 0 in 0.1 s');
  });

  it('`machine requests --history` shows it, --full too', () => {
    const lines = layoutHistory({ machineName: 'laptop', now: T0 + 10, history: summary.history, historyTotal: 1, logPresent: true, full: true, when: () => 'now', limitation: 'x' });
    expect(lines.join('\n')).toContain('= echo hello world');
  });

  it('an unfinished run shows it too', () => {
    const open = summarizeRequests(log([accepted]), { now: T0 + 10, isAllowed: () => false });
    expect(explainHistory(open.history[0] as never).text).toContain('"<@say> world" = echo hello world -> accepted');
  });
});

describe('activity: a received row carries the expansion', () => {
  it('`expanded` on the row of an accepted command, none on a plain one', () => {
    const page = buildActivity({
      self: SELF,
      sources: { sentLines: () => [], auditLines: () => log([accepted, done, { ts: iso(5), event: 'accepted', source: PEER, id: 'a2', shell: 'sh', command: 'ls' }]).reverse() },
      nameOf: () => 'desk',
      filter: {},
    });
    const byId = new Map(page.items.map((e) => [e.id, e]));
    expect(byId.get('a1')?.expanded).toBe('echo hello world');
    expect(byId.get('a2') !== undefined && 'expanded' in (byId.get('a2') as object)).toBe(false);
  });
});

describe('requests-list answer from another machine', () => {
  const group = (over: Partial<PendingGroup>): PendingGroup => ({ peer: PEER, peerName: 'laptop', shell: 'sh', command: '<@gone> x', count: 1, firstSeen: NOW, lastSeen: NOW, reason: 'not-listed', ...over });
  const held = (over: Partial<WaitingRequest>): WaitingRequest => ({ id: '00000001-0000-4000-8000-000000000000', peer: PEER, shell: 'sh', command: '<@say> x', since: NOW - 5, deadline: NOW + 595, ...over });
  it('keeps the note of a missing alias and the expansion of a renewal entry', () => {
    const answer = buildRequestsListAnswer({ id: 'a1b2c3d4-0000-4000-8000-000000000000', machine: { uuid: SELF.uuid, name: 'target' }, policyMode: 'admin', now: NOW, chain: { ok: true }, pendingTotal: 1, allowedNow: 0, waiting: [held({ renewalExpanded: 'echo hello' })], pending: [group({ expansionNote: '<@gone> is not defined in the policy in force' })] }, 1_048_576);
    const parsed = parseRequestsListAnswer(JSON.parse(JSON.stringify(answer)), 'a1b2c3d4-0000-4000-8000-000000000000');
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect(parsed.answer.pending[0]?.expansionNote).toBe('<@gone> is not defined in the policy in force');
    expect(parsed.answer.waiting[0]?.renewalExpanded).toBe('echo hello');
  });
});

const input = (over: Partial<RequestsLayoutInput> = {}): RequestsLayoutInput => ({ machine: { name: 'thinkcentre', policyMode: 'admin' }, remote: false, adminKeyHere: true, now: NOW, waiting: [], pending: [], pendingTotal: 0, allowedNow: 0, logPresent: true, full: false, age: () => 'now', ...over });
const notice = (state: 'held' | 'refused', over: Partial<ReadNotice> = {}): ReadNotice => {
  const { type: _type, ...rest } = buildRequestNotice({ id: '3f1c2d3e-4a5b-4c6d-8e7f-000000000001', peer: PEER, peerName: 'agent-box', shell: 'sh', command: '<@say> world', state, deadline: state === 'held' ? NOW + 600 : null, now: NOW });
  return { ...rest, machine: SELF.uuid, machineName: 'laptop', receivedAt: NOW, ...over };
};

describe('CLI block "reported by the other machines"', () => {
  it('a held notice shows what its alias stands for, under the table', () => {
    const text = layoutRequests(input({ notices: [notice('held', { expanded: 'echo hello world' })] })).join('\n');
    expect(text).toContain('<@say> world  expands to:  echo hello world');
  });
  it('a refused notice too', () => {
    const text = layoutRequests(input({ notices: [notice('refused', { expanded: 'echo hello world' })] })).join('\n');
    expect(text).toContain('expands to:  echo hello world');
  });
  it('a notice whose alias is not in the last policy shows the note, not nothing', () => {
    const note = '<@say> is not defined in the last policy signed for laptop (v3): see machine requests laptop';
    const text = layoutRequests(input({ notices: [notice('held', { expansionNote: note })] })).join('\n');
    expect(text).toContain('<@say> is not defined in the last policy signed for laptop (v3)');
  });
  it('a notice without alias adds no line', () => {
    const text = layoutRequests(input({ notices: [notice('held', { command: 'ls' })] })).join('\n');
    expect(text).not.toContain('expands to');
  });
});

describe('renewal lines', () => {
  const renewal = { reason: 'expired' as const, entry: '<@say> world', typed: false, own: false, note: 'expired at noon' };
  it('a held request shows what the entry it replaces stands for', () => {
    const w: WaitingRequest = { id: '00000001-0000-4000-8000-000000000000', peer: PEER, peerName: 'agent-box', shell: 'sh', command: '<@say> world', since: NOW - 5, deadline: NOW + 595, renewal, renewalExpanded: 'echo hello world' };
    const text = layoutRequests(input({ waiting: [w] })).join('\n');
    expect(text).toContain('renew entry "<@say> world" (00000001) expands to:  echo hello world');
  });
  it('a notice with a renewal too', () => {
    const text = layoutRequests(input({ notices: [notice('held', { renewal, renewalExpanded: 'echo hello world' })] })).join('\n');
    expect(text).toContain('renew entry "<@say> world" (3f1c2d3e on laptop) expands to:  echo hello world');
  });
});
