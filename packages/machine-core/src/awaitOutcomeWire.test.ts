import { describe, expect, it } from 'vitest';
import { buildOutcomeBody, decodeOutcomeBody, OUTCOME_CODES } from './awaitOutcomeWire.js';

// The `log-outcome` body v1 (awaited-call.md section 2.3): built by the node that applied, decoded by the origin. Pure.

const BASE = { proposalId: 'p1', index: 4, node: 'u-node', divergent: false } as const;

describe('buildOutcomeBody', () => {
  it('a plain done outcome is code ok, nothing else is invented', () => {
    expect(buildOutcomeBody({ ...BASE, state: 'done' }, { maxReasonChars: 200 })).toEqual({ v: 1, proposalId: 'p1', index: 4, node: 'u-node', state: 'done', code: 'ok', divergent: false });
  });

  it('carries code, exit, duration and start time of the run', () => {
    const b = buildOutcomeBody({ ...BASE, state: 'failed', code: 'exit-nonzero', exit: 3, durationMs: 12, startedAt: '2026-12-27T10:00:00.000Z', divergent: true, divergentSince: 4 }, { maxReasonChars: 200 });
    expect(b).toMatchObject({ state: 'failed', code: 'exit-nonzero', exit: 3, durationMs: 12, startedAt: '2026-12-27T10:00:00.000Z', divergent: true, divergentSince: 4 });
  });

  it('a refusal (done + refused on the node) is failed + refused on the wire, what the aggregate reads as refused', () => {
    expect(buildOutcomeBody({ ...BASE, state: 'done', kind: 'refused', reason: 'no' }, { maxReasonChars: 200 })).toMatchObject({ state: 'failed', kind: 'refused', code: 'refused' });
  });

  it('refused carries its reason, printable ASCII, cut at the bound', () => {
    const b = buildOutcomeBody({ ...BASE, state: 'done', kind: 'refused', code: 'refused', reason: `bad\tinput \u00e9 ${'x'.repeat(300)}` }, { maxReasonChars: 200 });
    expect(b.kind).toBe('refused');
    expect(b.reason).toHaveLength(200);
    expect(b.reason).toMatch(/^[\x20-\x7e]+$/);
  });

  it('a failed or unsupported outcome never carries a reason or a fix (the machine own text and child output stay local)', () => {
    const f = buildOutcomeBody({ ...BASE, state: 'failed', code: 'exit-nonzero', reason: 'secret stderr', fix: 'x' } as never, { maxReasonChars: 200 });
    expect(f).not.toHaveProperty('reason');
    expect(f).not.toHaveProperty('fix');
    const u = buildOutcomeBody({ ...BASE, state: 'failed', kind: 'unsupported', code: 'unsupported', reason: 'needs newer' }, { maxReasonChars: 200 });
    expect(u).not.toHaveProperty('reason');
  });

  it('a lost attachment carries its reason and round-trips', () => {
    const b = buildOutcomeBody({ ...BASE, state: 'failed', code: 'attachment-lost', reason: 'a.txt is nowhere', divergent: true, divergentSince: 4 }, { maxReasonChars: 200 });
    expect(b.reason).toBe('a.txt is nowhere');
    expect(decodeOutcomeBody(b, { maxReasonChars: 200 })).toEqual({ ok: true, body: b });
  });

  it('an empty code takes the default of its kind: ok, refused, unsupported; a failed outcome with no code throws', () => {
    expect(buildOutcomeBody({ ...BASE, state: 'done', kind: 'refused', reason: 'no' }, { maxReasonChars: 200 }).code).toBe('refused');
    expect(buildOutcomeBody({ ...BASE, state: 'failed', kind: 'unsupported' }, { maxReasonChars: 200 }).code).toBe('unsupported');
    expect(() => buildOutcomeBody({ ...BASE, state: 'failed' }, { maxReasonChars: 200 })).toThrow(/no code/);
  });

  it('a code outside the closed set throws, naming the set', () => {
    expect(() => buildOutcomeBody({ ...BASE, state: 'failed', code: 'whatever' }, { maxReasonChars: 200 })).toThrow(new RegExp(`whatever.*${OUTCOME_CODES[0]}`));
  });
});

describe('decodeOutcomeBody', () => {
  const good = { v: 1, proposalId: 'p1', index: 4, node: 'u-node', state: 'done', code: 'ok', divergent: false };
  const decode = (x: unknown) => decodeOutcomeBody(x, { maxReasonChars: 200 });

  it('round-trips a built body and ignores unknown fields', () => {
    const built = buildOutcomeBody({ ...BASE, state: 'done', kind: 'refused', reason: 'no', exit: 10, durationMs: 5, startedAt: 'x' }, { maxReasonChars: 200 });
    const r = decode({ ...built, extra: 'ignored' });
    expect(r).toEqual({ ok: true, body: built });
  });

  it('an unknown version is passed on (the aggregate audits it), as long as the proposal id is readable', () => {
    expect(decode({ v: 2, proposalId: 'p1', anything: 1 })).toMatchObject({ ok: true, body: { v: 2, proposalId: 'p1' } });
    expect(decode({ v: 2 })).toMatchObject({ ok: false });
  });

  it.each([
    ['not an object', 'x', /not an object/],
    ['missing proposalId', { ...good, proposalId: undefined }, /proposalId/],
    ['missing node', { ...good, node: undefined }, /node/],
    ['bad index', { ...good, index: 0 }, /index/],
    ['bad state', { ...good, state: 'pending' }, /state/],
    ['bad kind', { ...good, kind: 'weird' }, /kind/],
    ['code outside the set', { ...good, code: 'free text' }, /code/],
    ['bad exit', { ...good, exit: 1.5 }, /exit/],
    ['bad duration', { ...good, durationMs: -1 }, /durationMs/],
    ['divergent missing', { ...good, divergent: undefined }, /divergent/],
    ['reason over the bound', { ...good, kind: 'refused', code: 'refused', reason: 'x'.repeat(201) }, /reason/],
    ['reason not printable ASCII', { ...good, kind: 'refused', code: 'refused', reason: 'caf\u00e9' }, /reason/],
  ])('refuses %s with the field named', (_n, body, re) => {
    const r = decode(body);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.cause).toMatch(re);
  });
});
