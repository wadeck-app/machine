import { appendAudit, buildActivity, GENESIS_HASH, summarizeRequests, type Json } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { activityPage } from './activity.js';
import { requestsPage } from './requests.js';

// Where a command alias shows on the pages (#379 part 2): the row carries what it stands for (CommandCell shows `= <expanded>`), or the note that says why there is none.

const PEER = '11111111-1111-4111-8111-111111111111';
const SELF = { name: 'target', uuid: '22222222-2222-4222-8222-222222222222' };
const REPORTER = '33333333-3333-4333-8333-333333333333';
const NOW = Math.floor(Date.UTC(2026, 10, 20, 22, 0, 0) / 1000);
const iso = (offset: number) => new Date((NOW + offset) * 1000).toISOString();
const lines = (entries: Array<Record<string, Json>>): string[] => {
  const out: string[] = [];
  let prev = GENESIS_HASH;
  entries.forEach((entry, seq) => {
    const r = appendAudit({ prevHash: prev, seq, entry });
    out.push(r.line);
    prev = r.hash;
  });
  return out;
};
const answer = (audit: string[], over: Record<string, unknown> = {}): unknown => {
  const summary = summarizeRequests(audit, { now: NOW, isAllowed: () => false, nameOf: (u) => (u === PEER ? 'thinkcentre' : undefined) });
  return JSON.parse(JSON.stringify({ initialized: true, ok: true, self: SELF, policyMode: 'admin', adminKeyHere: false, logFile: '/x/audit.log', logPresent: true, now: NOW, summary, problems: [], notices: [], expiredNotices: [], ...over }));
};
const note = '<@gone> is not defined in the policy in force';

describe('requests page rows', () => {
  it('a pending row shows the expansion, or the note when the policy has no such alias', () => {
    const summary = { expanded: 'echo hello world' };
    const page = requestsPage(
      answer(lines([{ ts: iso(-5), event: 'refused', source: PEER, reason: 'not-listed', id: 'r1', shell: 'sh', command: '<@say> world' }]), {}),
      NOW,
    );
    expect(page.pending[0]?.expanded).toBeUndefined();
    const withSummary = answer(lines([{ ts: iso(-5), event: 'refused', source: PEER, reason: 'not-listed', id: 'r1', shell: 'sh', command: '<@say> world' }, { ts: iso(-4), event: 'refused', source: PEER, reason: 'not-listed', id: 'r2', shell: 'sh', command: '<@gone> x' }])) as { summary: { pending: Array<Record<string, unknown>> } };
    for (const g of withSummary.summary.pending) {
      if (g['command'] === '<@say> world') {
        Object.assign(g, summary);
      } else {
        g['expansionNote'] = note;
      }
    }
    const rows = new Map(requestsPage(withSummary, NOW).pending.map((p) => [p.command, p]));
    expect(rows.get('<@say> world')?.expanded).toBe('echo hello world');
    expect(rows.get('<@gone> x')?.expansionNote).toBe(note);
    expect(rows.get('<@gone> x')).not.toHaveProperty('expanded');
  });

  it('a notice row shows the expansion computed by the daemon, or its note; the renewal expansion rides along', () => {
    const stored = (over: Record<string, unknown>) => ({ machine: REPORTER, machineName: 'laptop', receivedAt: NOW - 20, id: 'aaaa1111-0000-4000-8000-000000000000', peer: PEER, peerName: 'thinkcentre', shell: 'sh', command: '<@say> world', commandTruncated: false, state: 'held', deadline: NOW + 580, ts: NOW - 30, ...over });
    const ok = requestsPage(answer([], { notices: [stored({ expanded: 'echo hello world' })] }), NOW).notices[0];
    expect(ok?.expanded).toBe('echo hello world');
    const missing = '<@say> is not defined in the last policy signed for laptop (v3): see machine requests laptop';
    expect(requestsPage(answer([], { notices: [stored({ expansionNote: missing })] }), NOW).notices[0]?.expansionNote).toBe(missing);
    expect(requestsPage(answer([], { notices: [stored({})] }), NOW).notices[0]).not.toHaveProperty('expanded');
    const renewal = { reason: 'expired', entry: '<@say> world', typed: false, own: false, note: 'expired at noon' };
    expect(requestsPage(answer([], { notices: [stored({ renewal, renewalExpanded: 'echo hello world' })] }), NOW).notices[0]?.renewalExpanded).toBe('echo hello world');
    expect(requestsPage(answer([], { expiredNotices: [stored({ expanded: 'echo hello world', deadline: NOW - 100, ts: NOW - 700, receivedAt: NOW - 650 })] }), NOW).expired[0]).toBeDefined();
  });

  it('a history row of a run that used an alias keeps the whole sentence, with the expansion, in its tooltip', () => {
    const page = requestsPage(answer(lines([{ ts: iso(-5), event: 'accepted', source: PEER, id: 'a1', shell: 'sh', command: '<@say> world', expanded: 'echo hello world', aliases: ['say'] }, { ts: iso(-4), event: 'completed', id: 'a1', exitCode: 0, timedOut: false, truncated: false, durationMs: 50 }])), NOW);
    expect(page.history[0]?.textTitle).toContain('sh "<@say> world" = echo hello world -> exit 0');
  });
});

describe('activity page rows', () => {
  it('a received row carries `expanded` (the Activity Command cell shows it); a plain one carries nothing', () => {
    const audit = lines([
      { ts: iso(-5), event: 'accepted', source: PEER, id: 'a1', shell: 'sh', command: '<@say> world', expanded: 'echo hello world', aliases: ['say'] },
      { ts: iso(-4), event: 'completed', id: 'a1', exitCode: 0, timedOut: false, truncated: false, durationMs: 50 },
      { ts: iso(-3), event: 'accepted', source: PEER, id: 'a2', shell: 'sh', command: 'ls' },
    ]);
    const page = buildActivity({ self: SELF, sources: { sentLines: () => [], auditLines: () => [...audit].reverse() }, nameOf: () => 'thinkcentre', filter: {} });
    const rows = activityPage(JSON.parse(JSON.stringify({ initialized: true, ok: true, self: SELF, now: NOW, page, runLog: { dir: '/x', files: 0, damagedLines: 0, recounted: [] }, auditDamagedLines: 0, auditLogFile: '/x/audit.log', auditLogPresent: true, machines: [] })), NOW).rows;
    expect(rows.find((r) => r.command === '<@say> world')?.expanded).toBe('echo hello world');
    expect(rows.find((r) => r.command === 'ls')).not.toHaveProperty('expanded');
  });
});
