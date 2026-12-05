import { describe, expect, it } from 'vitest';
import { SCENARIOS } from '../../commons/scenarioList.js';
import { activitySeveralSeed } from '../../commons/activitySeveralSeed.js';

// The scenario `activity-several` exists so that the layout check of the tables (scripts/check-layout.mjs) has an Activity page with every outcome and long texts.

const START = 1_800_000_000_000;

describe('activity-several scenario', () => {
  it('is offered on the Activity page and its route answers the page of the seed', () => {
    const s = SCENARIOS.find((x) => x.id === 'activity-several');
    expect(s?.pages).toEqual(['/activity']);
    const handler = s?.create().routes['GET /api/modules/machine/activity'];
    expect(handler).toBeDefined();
    const body = (handler as (i: unknown) => { body: ReturnType<typeof activitySeveralSeed> })({ params: {}, body: undefined }).body;
    expect(body.rows.length).toBe(body.total);
    expect(body.counts.sent + body.counts.received).toBe(body.total);
  });

  it('holds one row of every outcome, a sent and a received row, a long refusal detail, a long error cause and a long command', () => {
    const rows = activitySeveralSeed(START).rows;
    const outcomes = new Set(rows.map((r) => r.outcome));
    for (const o of ['ran', 'refused', 'denied', 'deadline', 'timeout', 'connection-lost', 'error', 'admin-failed']) expect(outcomes.has(o), o).toBe(true);
    expect(rows.some((r) => r.exitText === '1')).toBe(true);
    expect(rows.some((r) => r.resultText === 'refused (rate-limited)')).toBe(true);
    expect(rows.some((r) => r.direction === 'sent')).toBe(true);
    expect(rows.some((r) => r.direction === 'received')).toBe(true);
    expect(rows.some((r) => r.outcome === 'refused' && r.detailText.length > 40)).toBe(true);
    expect(rows.some((r) => r.outcome === 'error' && r.resultText.length > 100)).toBe(true);
    expect(rows.some((r) => r.command.length > 120)).toBe(true);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });
});
