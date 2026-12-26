import { describe, expect, it } from 'vitest';
import { policyOpEvents, policyChangedEvent, type OpItem } from './index.js';

const M = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER = '9c5b94b1-35aa-4f0b-8f6a-0123456789cd';
const item = (list: string, action: 'put' | 'remove', text = 'x'): OpItem => ({ list, shell: 'sh', text, action, expanded: text });
const ctx = { machine: M, id: 'op1', at: 1_800_000_000 };

describe('events of an admitted policy op (MACH-289)', () => {
  it('an allow and an unblock are machine.allow.signed, a removal and a deny machine.allow.revoked', () => {
    const events = policyOpEvents(ctx, [item('defaults', 'put'), item('deny', 'remove'), item(PEER, 'remove'), item('deny', 'put')]);
    expect(events.map((e) => [e.name, e.payload.peer, e.payload.decision])).toEqual([
      ['machine.allow.signed', 'defaults', 'allow'],
      ['machine.allow.signed', 'deny', 'unblock'],
      ['machine.allow.revoked', PEER, 'revoke'],
      ['machine.allow.revoked', 'deny', 'deny'],
    ]);
    expect(events[0]!.payload).toEqual({ machine: M, peer: 'defaults', id: 'op1', decision: 'allow', version: null, at: '2027-01-15T08:00:00.000Z' });
  });

  it('one event per list and decision, not per entry (50 entries on one list are one event)', () => {
    const items = Array.from({ length: 50 }, (_, i) => item('defaults', 'put', `c${i}`));
    expect(policyOpEvents(ctx, items)).toHaveLength(1);
  });

  it('only the items that took effect count (a write that lost changed nothing)', () => {
    const items = [item('defaults', 'put', 'a'), item('defaults', 'remove', 'b')];
    expect(policyOpEvents(ctx, items, new Set([1])).map((e) => e.name)).toEqual(['machine.allow.revoked']);
    expect(policyOpEvents(ctx, items, new Set())).toEqual([]);
  });
});

describe('event of an installed whole policy', () => {
  it('carries the version and the whole-policy marker', () => {
    expect(policyChangedEvent({ machine: M, id: 'doc1', at: 1_800_000_000 }, 12)).toEqual({
      name: 'machine.policy.changed',
      payload: { machine: M, peer: 'whole-policy', id: 'doc1', decision: 'installed', version: 12, at: '2027-01-15T08:00:00.000Z' },
    });
  });
});
