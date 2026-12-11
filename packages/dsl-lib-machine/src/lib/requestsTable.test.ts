import { describe, expect, it } from 'vitest';
import { askedCell, entryMatches, MAX_INLINE_BADGES, timesCaption, filterEntries, selectionOf, STATE_LABEL, typeBadge, typeText, type RequestEntry } from './requestsTable.js';

const entry = (over: Partial<RequestEntry>): RequestEntry => ({ key: 'k', kind: 'single', state: 'waiting', from: 'laptop', to: 'midgard2', shell: 'sh', command: 'ls', timesText: 'waiting now', askedAtMs: 1_000_000, askedFallback: '', canAllow: true, ...over });

describe('the unified table of the Requests page', () => {
  it('the times caption is empty for one time and for a reported notice, "x2" from 2', () => {
    expect(timesCaption('1 time')).toBe('');
    expect(timesCaption('reported')).toBe('');
    expect(timesCaption('waiting now')).toBe('');
    expect(timesCaption('2 times')).toBe('x2');
    expect(timesCaption('130 times')).toBe('x130');
  });

  it('a row shows 2 inline badges at most', () => {
    expect(MAX_INLINE_BADGES).toBe(2);
  });

  it('names the three states as the page does', () => {
    expect(STATE_LABEL).toEqual({ waiting: 'Waiting now', answered: 'Answered just now', refused: 'Refused' });
  });

  it('the Asked cell is the relative age, with the exact time as its title', () => {
    const cell = askedCell(entry({ askedAtMs: 1_000_000 }), 1_000_000 + 125_000);
    expect(cell.text).toBe('2 min ago');
    expect(cell.title).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it('a request with no known time shows the text the daemon gave, never an invented age', () => {
    expect(askedCell(entry({ askedAtMs: undefined, askedFallback: 'told 14:03' }), 5)).toEqual({ text: 'told 14:03', title: 'the exact time is not known' });
    expect(askedCell(entry({ askedAtMs: undefined, askedFallback: '' }), 5).text).toBe('unknown');
  });

  it('the state filter keeps answered rows under Waiting now (they were waiting a moment ago)', () => {
    const rows = [entry({ key: 'a', state: 'waiting' }), entry({ key: 'b', state: 'answered' }), entry({ key: 'c', state: 'refused' })];
    expect(filterEntries(rows, { state: 'all', query: '' }).map((r) => r.key)).toEqual(['a', 'b', 'c']);
    expect(filterEntries(rows, { state: 'waiting', query: '' }).map((r) => r.key)).toEqual(['a', 'b']);
    expect(filterEntries(rows, { state: 'refused', query: '' }).map((r) => r.key)).toEqual(['c']);
  });

  it('the text search looks at the command only, ignoring case and surrounding spaces', () => {
    expect(entryMatches(entry({ command: 'systemctl status Nginx' }), ' NGINX ')).toBe(true);
    expect(entryMatches(entry({ command: 'ls', from: 'nginx-box' }), 'nginx')).toBe(false);
    expect(entryMatches(entry({ command: 'ls' }), '')).toBe(true);
  });

  it('the Type column is a Single or Batch badge with the full sentence as its tooltip', () => {
    // The tooltip of the Type badge says it in full; the badge itself says Single or Batch (typeBadge).
    expect(typeText(entry({}))).toBe('One command');
    expect(typeText(entry({ kind: 'set', commandCount: 5 }))).toBe('A set of commands sent with machine batch-allow');
    expect(typeBadge('single')).toBe('Single');
    expect(typeBadge('set')).toBe('Batch');
  });

  it('the text search of a set looks at its entries too', () => {
    expect(entryMatches(entry({ kind: 'set', command: 'task remote', searchText: 'task remote\nsystemctl status nginx' }), 'nginx')).toBe(true);
    expect(entryMatches(entry({ kind: 'set', command: 'task remote' }), 'nginx')).toBe(false);
  });

  it('a set is never ticked in the batch bar: every one of its entries has to be read first', () => {
    const rows = [entry({ key: 'a', state: 'waiting' }), entry({ key: 's', kind: 'set', state: 'waiting' })];
    expect(selectionOf(rows, new Set(['a', 's'])).count).toBe(1);
  });

  it('the selection counts only what is still shown and splits it by what each button does', () => {
    const rows = [entry({ key: 'a', state: 'waiting' }), entry({ key: 'b', state: 'refused' }), entry({ key: 'c', state: 'answered' })];
    const sel = selectionOf(rows, new Set(['a', 'b', 'c', 'gone']));
    expect(sel.waiting.map((r) => r.key)).toEqual(['a']);
    expect(sel.refused.map((r) => r.key)).toEqual(['b']);
    expect(sel.count).toBe(2);
  });
});
