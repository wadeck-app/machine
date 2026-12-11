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
