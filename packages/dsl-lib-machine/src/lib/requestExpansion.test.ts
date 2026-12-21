import { describe, expect, it } from 'vitest';
import { expansionItems, type ExpansionFacts } from './requestExpansion.js';

// What the open row of the Requests table (variant B) says: 4 to 8 key/value lines, no value over 15 words (the reason a CALLER wrote is its own text and the only exception).

const NOW = Date.parse('2026-12-11T10:00:30');
const ASKED = Date.parse('2026-12-11T10:00:12');
const base = (over: Partial<ExpansionFacts> = {}): ExpansionFacts => ({ kind: 'single', shell: 'sh', command: 'make deploy', askedAtMs: ASKED, askedFallback: '', timesText: '1 time', signFor: 'midgard2', ...over });
const labels = (f: ExpansionFacts) => expansionItems(f, NOW).map((i) => i.label);
const valueOf = (f: ExpansionFacts, label: string) => String(expansionItems(f, NOW).find((i) => i.label === label)?.value);
const words = (s: string) => s.trim().split(/\s+/).filter((w) => w !== '').length;
const DECL = { format: 'json' as const, maxBytes: 65536, chars: ['letters' as const] };

describe('expansionItems of a single request', () => {
  it('a plain request has 3 lines: shell, exact time asked, times (no "Allow means": the button says it)', () => {
    expect(labels(base())).toEqual(['Shell', 'Asked at', 'Times asked']);
    expect(valueOf(base(), 'Shell')).toBe('sh');
    expect(valueOf(base(), 'Asked at')).toBe('2026-12-11 10:00:12');
    expect(valueOf(base(), 'Times asked')).toBe('1 time');
  });

  it('a renewal says what the Allow replaces instead of widening', () => {
    const f = base({ renewal: { note: 'entry used 3 of 3 call(s)' } });
    expect(labels(f)).not.toContain('Allow means');
    expect(valueOf(f, 'Renewal')).toBe('entry used 3 of 3 call(s); Allow replaces that entry.');
  });

  it('a renewal shows the text of the entry it replaces, with what it expands to', () => {
    const plain = base({ renewal: { note: 'expired at noon', entry: 'git status' } });
    expect(valueOf(plain, 'Replaces entry')).toBe('git status');
    const alias = base({ renewal: { note: 'expired at noon', entry: '<@say> world', expanded: 'echo hello world' } });
    expect(valueOf(alias, 'Replaces entry')).toBe('<@say> world = echo hello world');
    expect(labels(base({ renewal: { note: 'expired at noon' } }))).not.toContain('Replaces entry');
  });

  it('no "Allow means" line, whether Allow is offered or not', () => {
    expect(labels(base({ signFor: undefined }))).not.toContain('Allow means');
    expect(labels(base())).not.toContain('Allow means');
  });

  it('the exact time is "not known" rather than invented, and a notice has no times line', () => {
    const f = base({ askedAtMs: undefined, timesText: 'reported' });
    expect(valueOf(f, 'Asked at')).toBe('the exact time is not known');
    expect(labels(f)).not.toContain('Times asked');
  });

  it('keeps the detail the short tooltips lost: the full reachability text, the stdin declaration, the read-only rule, the caller ask', () => {
    const f = base({ command: 'hostname', reachability: 'not direct now (relay only, checked 8 s ago)', inputDecl: DECL, ask: { for: 'permanent' }, timesText: '3 times' });
    expect(valueOf(f, 'Reachability')).toBe('not direct now (relay only, checked 8 s ago)');
    expect(valueOf(f, 'Stdin')).toBe('json, letters, up to 64 KiB (broad); asked by the caller.');
    expect(valueOf(f, 'Read-only')).toMatch(/^hostname: /);
    expect(valueOf(f, 'Caller asks')).toMatch(/permanent/);
    expect(valueOf(f, 'Times asked')).toBe('3 times');
    expect(expansionItems(f, NOW).length).toBeLessThanOrEqual(8);
  });

  it('the read-only rule is 15 words at most: the list of what is not accepted, in brackets, is left out', () => {
    const text = valueOf(base({ command: 'systemctl status nginx' }), 'Read-only');
    expect(text).toMatch(/^systemctl status: reads the state of units\.$/);
    expect(words(text)).toBeLessThanOrEqual(15);
  });

  it('a broad stdin declaration says so', () => {
    expect(valueOf(base({ inputDecl: { format: 'text', maxBytes: 1024 * 1024, chars: ['utf8-text'] } }), 'Stdin')).toMatch(/broad/);
  });

  it('a reported and cut command is one Report line', () => {
    const f = base({ note: 'Reported by thinkcentre at 21:03, not read just now.', commandTruncated: true });
    expect(valueOf(f, 'Report')).toBe('Reported by thinkcentre at 21:03, not read just now. Command cut.');
  });

  it('no value is over 15 words, whatever facts the row has (the caller reason set aside)', () => {
    const f = base({ command: 'hostname', reachability: 'direct now (12 ms, checked 8 s ago)', inputDecl: DECL, renewal: { note: 'entry used 3 of 3 call(s)' }, ask: { times: 5, for: '1 day' }, note: 'Reported by thinkcentre at 21:03, not read just now.', commandTruncated: true, timesText: '12 times' });
    for (const i of expansionItems(f, NOW)) expect(words(String(i.value)), `${i.label}: ${i.value}`).toBeLessThanOrEqual(15);
  });
});

describe('expansionItems of a set', () => {
  const set = (over: Partial<ExpansionFacts> = {}): ExpansionFacts => ({ kind: 'set', askedAtMs: ASKED, askedFallback: '', timesText: '1 time', signFor: 'midgard2', set: { count: 5, tool: 'task 2026.12.1', why: 'start of the agent session', digest: 'abcdef012345', stdinCount: 1 }, ...over });

  it('a set says only the reason the caller gave: no Allow means, no folded count/time/stdin/digest', () => {
    expect(labels(set())).toEqual(['Reason given']);
    expect(labels(set({ set: { count: 5, digest: 'abc', stdinCount: 0 } }))).toEqual([]);
  });

  it('every value is 15 words at most', () => {
    for (const i of expansionItems(set(), NOW)) expect(words(String(i.value))).toBeLessThanOrEqual(15);
  });
});
