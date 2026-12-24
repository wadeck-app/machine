import { describe, expect, it } from 'vitest';
import { buildRows, forgetConfirmedAllowed, leftText, NOT_SELECTABLE_REASON, type RowsInput } from './requestsTableRows.js';

const held = { id: 'h1', shell: 'bash', command: 'ls', peer: 'p', peerText: 'alice', secondsLeft: 100, askedText: '1 min ago', canAllow: true, nextCommand: '' };
const input = (over: Partial<RowsInput>): RowsInput => ({ held: [], refused: [], sets: [], allow: undefined, records: {}, hidden: {}, allowedRefused: new Set(), undelivered: {}, setsAnswered: new Set(), setsActive: {}, fetchedAt: 0, elapsedSince: () => 0, ...over }) as RowsInput;

describe('leftText', () => {
  it('is short: hours and minutes, minutes, seconds, expired', () => {
    expect(leftText(3 * 3600 + 120)).toBe('3 h 2 min left');
    expect(leftText(125)).toBe('2 min left');
    expect(leftText(42)).toBe('42 s left');
    expect(leftText(0)).toBe('expired');
  });
});

describe('buildRows', () => {
  it('a held request that waits can be allowed and denied', () => {
    const [row] = buildRows(input({ held: [held as never] }));
    expect(row).toMatchObject({ state: 'waiting', allowable: true, denyable: true, expired: false, kind: 'single' });
  });
  it('a held request whose countdown ran out is expired, neither allowable nor denyable', () => {
    const [row] = buildRows(input({ held: [held as never], elapsedSince: () => 200 }));
    expect(row).toMatchObject({ expired: true, allowable: false, denyable: false });
  });
  it('a held request with an Allow record is answered: no more Allow or Deny', () => {
    const [row] = buildRows(input({ held: [held as never], records: { h1: { record: {} as never } } }));
    expect(row).toMatchObject({ state: 'answered', stateRank: 1, showAllow: false, showDeny: false });
  });
});

describe('buildRows: the Allow of a set (D-set-actions-in-bar)', () => {
  const entry = (index: number, selected: boolean) => ({ index, id: `e${index}`, shell: 'sh', text: `cmd ${index}`, kind: 'exact', hintText: '5 calls', status: 'new', pickable: true, selected });
  const item = { set: { id: 's1', name: 'Batch', peerText: 'alice', secondsLeft: 100, machine: { uuid: 'u', name: 'laptop' }, entries: [entry(1, true), entry(2, false)] }, machineRef: 'self', canAllow: true, allowNote: '', fetchedAtMs: 0 };
  it('has ONE Allow action (no Review) that is offered while the set waits', () => {
    const [row] = buildRows(input({ sets: [item as never] }));
    expect(row).toMatchObject({ isSet: true, showAllow: true, showDeny: true, allowable: true });
    expect(row).not.toHaveProperty('showReview');
  });
  it('is allowable only while something is ticked (the ticks of the table, not the proposal of the page)', () => {
    const none = buildRows(input({ sets: [item as never], hasSelection: () => false }))[0];
    expect(none).toMatchObject({ allowable: false, denyable: true });
    const some = buildRows(input({ sets: [item as never], hasSelection: () => true }))[0];
    expect(some).toMatchObject({ allowable: true });
  });
});

// A row that offers no possible action has no live checkbox (a box that leads nowhere): `selectable` is what the table reads (`selectableCondition`), NOT_SELECTABLE_REASON its tooltip.
describe('buildRows: every row state, selectable only when an action is possible', () => {
  const refusedRow = { peer: 'p', peerText: 'alice', shell: 'sh', command: 'machine status', countText: '2 times', firstSeenText: '', lastSeenText: '', lastSeenAt: 1, nextCommand: '', nextWhere: '' };
  const group = (available: boolean) => ({ machine: { uuid: 'u', name: 'pc' }, allow: { available, machine: { uuid: 'u', name: 'pc' }, note: '' }, rows: [refusedRow as never] });
  const setItem = (canAllow: boolean, secondsLeft: number) => ({ set: { id: 's1', name: 'Batch', peerText: 'alice', secondsLeft, machine: { uuid: 'u', name: 'laptop' }, entries: [{ index: 1, id: 'e1', shell: 'sh', text: 'x', kind: 'exact', hintText: '', status: 'new', pickable: true, selected: true }] }, machineRef: 'self', canAllow, allowNote: 'n', fetchedAtMs: 0 });
  const CASES: Array<{ state: string; build: () => Partial<RowsInput>; selectable: boolean }> = [
    { state: 'held, waiting', build: () => ({ held: [held as never] }), selectable: true },
    { state: 'held, waiting, local mode (Deny still possible)', build: () => ({ held: [{ ...held, canAllow: false } as never] }), selectable: true },
    { state: 'held, expired', build: () => ({ held: [held as never], elapsedSince: () => 200 }), selectable: false },
    { state: 'held, answered', build: () => ({ held: [held as never], records: { h1: { record: {} as never } } }), selectable: false },
    { state: 'refused, allowed here', build: () => ({ refused: [group(true)] }), selectable: true },
    { state: 'refused, local mode (Hide still possible)', build: () => ({ refused: [group(false)] }), selectable: true },
    { state: 'refused, Allow running (kept)', build: () => ({ refused: [group(true)], undelivered: { [JSON.stringify(["u", "p", "sh", "machine status"])]: {} } }), selectable: false },
    { state: 'set, waiting', build: () => ({ sets: [setItem(true, 100) as never] }), selectable: true },
    { state: 'set, expired', build: () => ({ sets: [setItem(true, 0) as never] }), selectable: false },
  ];
  it.each(CASES)('$state', ({ build, selectable }) => {
    const rows = buildRows(input(build()));
    expect(rows).toHaveLength(1);
    const row = rows[0] as (typeof rows)[number];
    // The invariant: a live box means an action can be taken on the row; no action, no live box.
    expect(row.selectable).toBe(selectable);
    expect(row.selectable).toBe(row.allowable || row.denyable);
  });
  it('the reason is a plain sentence', () => {
    expect(NOT_SELECTABLE_REASON).toBe('Nothing can be done with this row: it ended or is already being answered.');
  });
});

// MACH-215 (T8): a refused row the owner allowed leaves the page at once, and the memory of it ends once a fresh list no longer carries it, so a later refusal of the same command shows again.
describe('forgetConfirmedAllowed', () => {
  it('keeps the keys a fresh list still carries (not caught up yet) and drops the ones it no longer carries', () => {
    const kept = forgetConfirmedAllowed(new Set(['a', 'b']), new Set(['a']));
    expect([...kept]).toEqual(['a']);
  });

  it('returns the same set when nothing changes (no render loop)', () => {
    const before = new Set(['a']);
    expect(forgetConfirmedAllowed(before, new Set(['a', 'c']))).toBe(before);
  });
});
