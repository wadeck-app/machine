import { explainHistory } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { requestsHistorySeed } from '../../commons/machinesRequestsHistorySeed.js';
import { historyTextTitle, shortHistorySentence } from '../../commons/historySentence.js';

// The scenario `requests-history` exists to see "Clear history" on a page with a history (scripts/check-layout.mjs presses it).

const P = '/api/modules/machine';
const START = 1_800_000_000_000;

describe('requests-history seed', () => {
  it('lists ten entries, newest first, each with its epoch seconds `at`', () => {
    const routes = requestsRoutes(requestsHistorySeed(START), () => START);
    const body = (routes[`GET ${P}/requests`] as (i: unknown) => { body: { history: Array<{ at: number; whenText: string }>; historyTotal: number } })({ params: {} }).body;
    expect(body.history).toHaveLength(10);
    expect(body.historyTotal).toBe(10);
    const ats = body.history.map((h) => h.at);
    expect(ats).toEqual([...ats].sort((a, b) => b - a));
    expect(ats[0]).toBe(START / 1000 - 20);
    expect(body.history[0]?.whenText).toBe('20 s ago');
  });

  it('shows the explained wording and the tooltips of the real page (task 259): a sentence, a Kind tone and title, a What title', () => {
    const routes = requestsRoutes(requestsHistorySeed(START), () => START);
    const body = (routes[`GET ${P}/requests`] as (i: unknown) => { body: { history: Array<{ text: string; kind: string; kindTitle?: string; kindTone?: string; textTitle?: string }> } })({ params: {} }).body;
    // At most 10 words a sentence on the page (#321).
    for (const h of body.history) expect(h.text.trim().split(/\s+/).length).toBeLessThanOrEqual(10);
    const rows = body.history.filter((h) => h.textTitle !== undefined);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const h of rows) {
      expect(h.kindTitle?.length).toBeGreaterThan(10);
      expect(['default', 'info', 'success', 'warning', 'danger']).toContain(h.kindTone);
      // The raw event name is only in the tooltip, never in the sentence.
      expect(h.text).not.toMatch(/daemon-stopping|request-notice|unknown-message/);
    }
    expect(rows.map((h) => h.textTitle).join(' ')).toMatch(/daemon-stopping/);
    expect(rows.map((h) => h.textTitle).join(' ')).toMatch(/request-notice-end/);
    expect(rows.map((h) => h.textTitle).join(' ')).toMatch(/unknown-message/);
  });

  it('the three explained rows are exactly what explainHistory says of the matching entries (the scenario cannot drift from the page)', () => {
    const routes = requestsRoutes(requestsHistorySeed(START), () => START);
    const body = (routes[`GET ${P}/requests`] as (i: unknown) => { body: { history: Array<{ text: string; kindTitle?: string; kindTone?: string; textTitle?: string }> } })({ params: {} }).body;
    const real = [
      explainHistory({ at: 0, kind: 'session', event: 'daemon-stopping', verified: true, reason: 'command', facts: { holds: '1', running: '0' } }),
      explainHistory({ at: 0, kind: 'session', event: 'request-notice-end', verified: true, peerName: 'thinkcentre', id: 'r-1', facts: { outcome: 'allowed' } }),
      explainHistory({ at: 0, kind: 'refused', event: 'refused', verified: true, peerName: 'mac-m2', reason: 'unknown-message' }),
    ];
    const seeded = body.history.filter((h) => h.textTitle !== undefined).sort((a, b) => (a.textTitle as string).localeCompare(b.textTitle as string));
    const expectedTitle = (e: (typeof real)[number]): string | undefined => historyTextTitle(e.text, shortHistorySentence(e.text), e.title);
    const expected = [...real].sort((a, b) => (expectedTitle(a) as string).localeCompare(expectedTitle(b) as string));
    expect(seeded.map((h) => ({ text: h.text, kindTitle: h.kindTitle, kindTone: h.kindTone, textTitle: h.textTitle }))).toEqual(expected.map((e) => ({ text: shortHistorySentence(e.text), kindTitle: e.kindTitle, kindTone: e.tone, textTitle: expectedTitle(e) })));
  });
});
