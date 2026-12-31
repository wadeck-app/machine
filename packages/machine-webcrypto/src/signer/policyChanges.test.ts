import type { PolicyBody, PolicyEntry } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { NOW, U2, policyBody } from '#test-support/signerBodies.js';
import { POLICY_DOMAIN } from '../documents.js';
import { summarize } from './summary.js';

// MACH-338: a review against a previous policy shows exactly what changes (added, removed, old -> new), never hiding a change.

const limited = { maxCalls: 1 };
const entry = (command: string, over: Partial<PolicyEntry> = {}): PolicyEntry => ({ shell: 'bash', command, ...over }) as PolicyEntry;

function policy(defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody {
  const { deny: _deny, ...rest } = policyBody() as unknown as PolicyBody;
  return { ...rest, v: 1, version: 8, baseVersion: 7, defaults, peers: {}, ...over } as PolicyBody;
}
const edited = (defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => policy(defaults, { version: 9, baseVersion: 8, ...over });
const sum = (body: PolicyBody, baseline: PolicyBody) => summarize(POLICY_DOMAIN, body, { now: NOW, baseline });
const changes = (s: ReturnType<typeof sum>) => s.lines.filter(l => l.change !== undefined).map(l => l.change);

const many = Array.from({ length: 43 }, (_, i) => entry(`c${i}`));

describe('what changes against the previous policy', () => {
  it('one lifetime among 44 commands is ONE change "old -> new"; the 43 others are folded and counted', () => {
    const s = sum(edited([...many, entry('task new')]), policy([...many, entry('task new', { limits: limited })]));
    expect(changes(s)).toEqual(['Changed, 1 call -> permanent: bash "task new"']);
    expect(s.baseline).toMatchObject({ added: 0, removed: 0, changed: 1, unchanged: 43 });
    expect(s.widens).toBe(true);
    expect(s.widenCount).toBe(1);
    expect(s.lines.filter(l => l.kind === 'unchanged')).toHaveLength(30);
    expect(s.text).toContain('+13 more unchanged commands not shown');
  });

  it('a shorter lifetime is shown as a change and widens nothing', () => {
    const s = sum(edited([entry('task new', { limits: limited })]), policy([entry('task new')]));
    expect(changes(s)).toEqual(['Changed, permanent -> 1 call: bash "task new"']);
    expect(s.widens).toBe(false);
  });

  it('added and removed commands are each said, with the list of a peer named', () => {
    const s = sum(edited([entry('a'), entry('new')], { peers: { [U2]: [] } }), policy([entry('a'), entry('old')]));
    expect(changes(s)).toEqual(['Added, permanent: bash "new"', 'Removed: bash "old"', 'Own list added for peer 22222222: it gets ONLY that list (0 commands)']);
  });

  it('no change is ever cut by the budget: 40 added, 40 removed and 40 lifetimes are all there', () => {
    const list = (p: string, over: Partial<PolicyEntry> = {}) => Array.from({ length: 40 }, (_, i) => entry(`${p}${i}`, over));
    const s = sum(edited([...list('kept'), ...list('new')]), policy([...list('kept', { limits: limited }), ...list('old')]));
    expect(changes(s)).toHaveLength(120);
    expect(s.complete).toBe(true);
  });

  it('new and lifted blocks and a changed cap of a list are changes too', () => {
    const s = sum(edited([entry('a')], { v: 7, deny: [{ shell: 'bash', command: 'halt' }], maxEntriesPerList: 800 }), policy([entry('a')], { v: 3, deny: [{ shell: 'bash', command: 'rm x' }] }));
    expect(changes(s)).toEqual(['Cap of a list: 500 -> 800 entries', 'Blocked, added: bash "halt"', 'Unblocked: bash "rm x"']);
  });
});
