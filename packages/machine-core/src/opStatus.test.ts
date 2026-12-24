import { describe, expect, it } from 'vitest';
import { OP_STATUS_MAX_IDS, buildOpStatusAnswer, buildOpStatusRequest, deriveOpStatus, parseOpStatusAnswer, parseOpStatusRequest, type OpStatusView } from './opStatus.js';

// `op-status` (policy-deltas-candidate.md 3.2, decision 46): unsigned, display only. The id is the capability.

const id = (n: number): string => String(n).padStart(22, '0');
const view = (over: Partial<OpStatusView> = {}): OpStatusView => ({ store: 'ok', retained: [], covered: [], admissions: [], deferred: [], ...over });

describe('request', () => {
  it('round-trips one to OP_STATUS_MAX_IDS ids', () => {
    const frame = buildOpStatusRequest([id(1), id(2)]);
    expect(parseOpStatusRequest(frame)).toEqual({ ok: true, request: { id: frame.id, ids: [id(1), id(2)] } });
  });
  it.each([
    ['no ids', { ids: [] }],
    ['too many ids', { ids: Array.from({ length: OP_STATUS_MAX_IDS + 1 }, (_, i) => id(i)) }],
    ['a bad id', { ids: ['short'] }],
    ['a duplicate id', { ids: [id(1), id(1)] }],
    ['an unknown field', { ids: [id(1)], extra: 1 }],
    ['a bad frame id', { ids: [id(1)], id: 'nope' }],
    ['ids that are not an array', { ids: 'x' }],
  ])('refuses %s with the field named', (_n, over) => {
    const r = parseOpStatusRequest({ ...buildOpStatusRequest([id(1)]), ...over });
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.message).toMatch(/^op-status: /);
  });
  it('refuses a non-object', () => {
    expect(parseOpStatusRequest(null).ok).toBe(false);
    expect(parseOpStatusRequest([]).ok).toBe(false);
  });
  it('buildOpStatusRequest refuses an empty or oversized list (the caller batches)', () => {
    expect(() => buildOpStatusRequest([])).toThrow(/at least one/);
    expect(() => buildOpStatusRequest(Array.from({ length: OP_STATUS_MAX_IDS + 1 }, (_, i) => id(i)))).toThrow(/at most 64/);
  });
});

describe('deriveOpStatus', () => {
  it('a retained op is admitted', () => {
    expect(deriveOpStatus(view({ retained: [id(1)] }), [id(1)])).toEqual([{ id: id(1), state: 'admitted' }]);
  });
  it('a covered op, or an admitted op that is no longer retained, is lifted', () => {
    const v = view({ covered: [id(1)], admissions: [{ id: id(2), outcome: 'admitted' }] });
    expect(deriveOpStatus(v, [id(1), id(2)]).map((e) => e.state)).toEqual(['lifted', 'lifted']);
  });
  it('retained beats an admitted row', () => {
    expect(deriveOpStatus(view({ retained: [id(1)], admissions: [{ id: id(1), outcome: 'admitted' }] }), [id(1)])[0]?.state).toBe('admitted');
  });
  it('a refused row carries the reason, a deferred row carries the reason', () => {
    const v = view({ admissions: [{ id: id(1), outcome: 'refused', reason: 'expired' }], deferred: [{ id: id(2), reason: 'store-full' }] });
    expect(deriveOpStatus(v, [id(1), id(2)]).map((e) => e.state)).toEqual(['refused:expired', 'deferred:store-full']);
  });
  it('a refused row beats an older deferred row of the same id', () => {
    const v = view({ admissions: [{ id: id(1), outcome: 'refused', reason: 'expired' }], deferred: [{ id: id(1), reason: 'not-yet-valid' }] });
    expect(deriveOpStatus(v, [id(1)])[0]?.state).toBe('refused:expired');
  });
  it('an id nobody knows is unknown; the order of the question is kept', () => {
    expect(deriveOpStatus(view(), [id(3), id(1)])).toEqual([{ id: id(3), state: 'unknown' }, { id: id(1), state: 'unknown' }]);
  });
  it.each(['old-layout', 'damaged', 'missing', 'rolled-back', 'io'] as const)('a target in state %s answers unknown for everything (no status row exists)', (store) => {
    const v = view({ store, retained: [id(1)], deferred: [{ id: id(2), reason: 'x' }] });
    expect(deriveOpStatus(v, [id(1), id(2)]).map((e) => e.state)).toEqual(['unknown', 'unknown']);
  });
});

describe('answer', () => {
  const frame = buildOpStatusRequest([id(1), id(2)]);
  const answer = () => buildOpStatusAnswer({ id: frame.id, now: 1_800_000_000, opsLevel: 1, view: view({ retained: [id(1), id(5)] }), ids: [id(1), id(2)] });

  it('carries the target clock, the level, the store state, the retained count and one result per id', () => {
    expect(answer()).toEqual({ type: 'op-status', id: frame.id, now: 1_800_000_000, opsLevel: 1, store: 'ok', retainedCount: 2, results: [{ id: id(1), state: 'admitted' }, { id: id(2), state: 'unknown' }] });
  });
  it('parses back to the same answer', () => {
    expect(parseOpStatusAnswer(answer(), frame.id, [id(1), id(2)])).toEqual({ ok: true, answer: answer() });
  });
  it.each([
    ['another request', (a: any) => ({ ...a, id: '00000000-0000-4000-8000-000000000000' })],
    ['an unknown field', (a: any) => ({ ...a, secret: 1 })],
    ['a result for an id nobody asked', (a: any) => ({ ...a, results: [{ id: id(9), state: 'admitted' }, a.results[1]] })],
    ['missing results', (a: any) => ({ ...a, results: [a.results[0]] })],
    ['a state with a free text', (a: any) => ({ ...a, results: [{ id: id(1), state: 'refused: rm -rf /' }, a.results[1]] })],
    ['a bad store state', (a: any) => ({ ...a, store: 'fine' })],
    ['a bad counter', (a: any) => ({ ...a, retainedCount: -1 })],
  ])('refuses %s as an incompatible peer', (_n, mutate) => {
    const r = parseOpStatusAnswer(mutate(answer()), frame.id, [id(1), id(2)]);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.message).toMatch(/incompatible version/);
  });
});
