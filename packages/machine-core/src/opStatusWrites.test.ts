import { describe, expect, it } from 'vitest';
import { buildOpStatusAnswer, buildOpStatusRequest, deriveOpStatus, parseOpStatusAnswer, type OpStatusView } from './opStatus.js';
import { describeOpState } from './restrictionOp.js';
import { POLICY_OP_LEVEL } from './policyOp.js';
import { emptyOpsCapability, parseOpsCapability, queryWritesCapability, recordOpsCapability } from './opsCapability.js';

// MACH-239 step 3: what `op-status` says about allow writes (admitted, shadowed, refused, deferred), the plain words, and the `writes` capability (D-237-1).
// Written next to opStatus.test.ts, which stays untouched: every restriction answer is byte for byte what it was.

const id = (n: number): string => String(n).padStart(22, '0');
const view = (over: Partial<OpStatusView> = {}): OpStatusView => ({ store: 'ok', retained: [], covered: [], admissions: [], deferred: [], ...over });
const TARGET = '11111111-1111-4111-8111-111111111111';
const ctx = { name: 'peer', now: 100, notAfter: 1000 };

describe('deriveOpStatus with write rows', () => {
  it('reports the state of the write rows, whatever the restriction store says (an old layout target holds writes too)', () => {
    const v = view({ store: 'old-layout', writes: [{ id: id(1), state: 'admitted' }, { id: id(2), state: 'shadowed' }, { id: id(3), state: 'refused:clock-ahead' }, { id: id(4), state: 'deferred:store-full' }] });
    expect(deriveOpStatus(v, [id(1), id(2), id(3), id(4), id(5)]).map((e) => e.state)).toEqual(['admitted', 'shadowed', 'refused:clock-ahead', 'deferred:store-full', 'unknown']);
  });

  it('a view without write rows answers exactly as before', () => {
    expect(deriveOpStatus(view({ retained: [id(1)] }), [id(1), id(2)])).toEqual([{ id: id(1), state: 'admitted' }, { id: id(2), state: 'unknown' }]);
  });
});

describe('answer', () => {
  const frame = buildOpStatusRequest([id(1)]);
  it('carries writes: true only when this build takes allow writes, and the parser reads it back', () => {
    const answer = buildOpStatusAnswer({ id: frame.id, now: 5, opsLevel: POLICY_OP_LEVEL, view: view(), ids: [id(1)], writes: true });
    expect(answer.writes).toBe(true);
    const parsed = parseOpStatusAnswer(JSON.parse(JSON.stringify(answer)), frame.id, [id(1)]);
    expect(parsed).toMatchObject({ ok: true, answer: { writes: true } });
  });

  it('without the capability the answer has no writes field at all (byte for byte as before)', () => {
    const answer = buildOpStatusAnswer({ id: frame.id, now: 5, opsLevel: POLICY_OP_LEVEL, view: view(), ids: [id(1)] });
    expect('writes' in answer).toBe(false);
  });

  it('refuses writes that is not true', () => {
    const answer = { ...buildOpStatusAnswer({ id: frame.id, now: 5, opsLevel: 1, view: view(), ids: [id(1)] }), writes: 'yes' };
    expect(parseOpStatusAnswer(answer, frame.id, [id(1)]).ok).toBe(false);
  });

  it('accepts the shadowed state', () => {
    const answer = buildOpStatusAnswer({ id: frame.id, now: 5, opsLevel: 1, view: view({ writes: [{ id: id(1), state: 'shadowed' }] }), ids: [id(1)] });
    expect(parseOpStatusAnswer(JSON.parse(JSON.stringify(answer)), frame.id, [id(1)])).toMatchObject({ ok: true, answer: { results: [{ state: 'shadowed' }] } });
  });
});

describe('describeOpState in plain words', () => {
  it('shadowed: says that a later write on the same command wins, and what to do', () => {
    const t = describeOpState('shadowed', ctx);
    expect(t).toMatchObject({ label: 'shadowed', final: true });
    expect(t.cause).toMatch(/peer.*later.*same command/);
    expect(t.fix).toMatch(/sign it again/);
  });

  it('refused clock-ahead names the clock of the signing machine', () => {
    const t = describeOpState('refused:clock-ahead', ctx);
    expect(t.cause).toMatch(/clock-ahead/);
    expect(t.fix).toMatch(/clock.*signing machine|time sync/);
  });

  it('refused window-too-long and deferred store-full are not "an update is needed"', () => {
    expect(describeOpState('refused:window-too-long', ctx).fix).toMatch(/30 days/);
    expect(describeOpState('deferred:deny-list-full', ctx).fix).not.toMatch(/cli update/);
  });
});

describe('writes capability (D-237-1: a separate field, the op level stays 1)', () => {
  it('records writes next to the level, and a query for writes needs it', () => {
    const none = emptyOpsCapability();
    expect(queryWritesCapability(none, TARGET, { name: 'peer' })).toMatchObject({ capable: false, known: false });
    const lvl = recordOpsCapability(none, { target: TARGET, level: 1, source: 'op-status', now: 10 });
    expect(queryWritesCapability(lvl, TARGET, { name: 'peer' })).toMatchObject({ capable: false, known: true });
    expect(queryWritesCapability(lvl, TARGET, { name: 'peer' }).message).toMatch(/machine admin policy refresh peer/);
    const w = recordOpsCapability(lvl, { target: TARGET, level: 1, source: 'op-status', now: 20, writes: true });
    expect(queryWritesCapability(w, TARGET, { name: 'peer' })).toMatchObject({ capable: true });
  });

  it('an answer that says writes: false (a downgrade that was seen) removes it, an answer that does not say keeps it, an older answer never replaces a newer one', () => {
    let r = recordOpsCapability(emptyOpsCapability(), { target: TARGET, level: 1, source: 'op-status', now: 20, writes: true });
    r = recordOpsCapability(r, { target: TARGET, level: 1, source: 'op-status', now: 10 });
    expect(queryWritesCapability(r, TARGET, { name: 'peer' }).capable).toBe(true);
    r = recordOpsCapability(r, { target: TARGET, level: 1, source: 'op-status', now: 30, writes: false });
    expect(queryWritesCapability(r, TARGET, { name: 'peer' }).capable).toBe(false);
    r = recordOpsCapability(r, { target: TARGET, level: 1, source: 'admitted', now: 40, writes: true });
    r = recordOpsCapability(r, { target: TARGET, level: 1, source: 'admitted', now: 50 });
    expect(queryWritesCapability(r, TARGET, { name: 'peer' }).capable).toBe(true);
    r = recordOpsCapability(r, { target: TARGET, level: 1, source: 'op-status', now: 60, writes: false });
    expect(queryWritesCapability(r, TARGET, { name: 'peer' }).capable).toBe(false);
  });

  it('level 0 is never writes-capable', () => {
    const r = recordOpsCapability(emptyOpsCapability(), { target: TARGET, level: 0, source: 'op-status', now: 1, writes: true });
    expect(queryWritesCapability(r, TARGET, { name: 'peer' }).capable).toBe(false);
  });

  it('the record round-trips through the strict parser, and a record without writes is unchanged', () => {
    const r = recordOpsCapability(emptyOpsCapability(), { target: TARGET, level: 1, source: 'admitted', now: 5, writes: true });
    expect(parseOpsCapability(JSON.parse(JSON.stringify(r)))).toEqual({ ok: true, record: r });
    const plain = recordOpsCapability(emptyOpsCapability(), { target: TARGET, level: 1, source: 'admitted', now: 5 });
    expect(Object.keys(plain.targets[TARGET] ?? {}).sort()).toEqual(['at', 'level', 'source']);
  });

  it('refuses writes that is not true in a record', () => {
    expect(parseOpsCapability({ v: 1, targets: { [TARGET]: { level: 1, source: 'admitted', at: 1, writes: 'x' } } }).ok).toBe(false);
  });
});
