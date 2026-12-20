import { describe, expect, it } from 'vitest';
import { buildRows, leftText, type RowsInput } from './requestsTableRows.js';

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
