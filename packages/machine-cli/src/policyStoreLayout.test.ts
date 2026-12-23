import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadNetwork, installPolicy } from './network.js';
import { NOW, entry, makeStoreFixture, type StoreFixture } from './policyStoreFixture.js';

// P3 regression: a target that never admits an op keeps TODAY's layout, byte for byte and name for name (policy-deltas-candidate.md 2.5 "Layouts and entry").

let fx: StoreFixture;
beforeEach(() => {
  fx = makeStoreFixture();
});
afterEach(() => rmSync(fx.dir, { recursive: true, force: true }));

const names = (): string[] => readdirSync(fx.dir).filter((n) => n.startsWith('policy')).sort();
const text = (name: string): string => readFileSync(join(fx.dir, name), 'utf8');

describe('old layout is unchanged when no op was ever admitted', () => {
  it('a first install writes exactly policy.json and policy-state.json, with the bytes of today', () => {
    const p1 = fx.policy(1, [entry('uptime')]);
    installPolicy(fx.dir, p1, { now: NOW });
    expect(names()).toEqual(['policy-state.json', 'policy.json']);
    expect(text('policy.json')).toBe(`${JSON.stringify(p1, null, 2)}\n`);
    expect(text('policy-state.json')).toBe(`${JSON.stringify({ v: 1, version: 1, highestSeen: 1 }, null, 2)}\n`);
  });

  it('a policy with blocks goes to policy-deny.json and policy.json is removed; the mirror never gains a gen field', () => {
    installPolicy(fx.dir, fx.policy(1, [entry('uptime')]), { now: NOW });
    const p2 = fx.policy(2, [entry('uptime')], { deny: [{ shell: 'sh', command: 'reboot' }] });
    installPolicy(fx.dir, p2, { now: NOW });
    expect(names()).toEqual(['policy-deny.json', 'policy-state.json']);
    expect(text('policy-deny.json')).toBe(`${JSON.stringify(p2, null, 2)}\n`);
    expect(text('policy-state.json')).toBe(`${JSON.stringify({ v: 1, version: 2, highestSeen: 2 }, null, 2)}\n`);
  });

  it('loadNetwork reads it as before: the policy, no problem', () => {
    installPolicy(fx.dir, fx.policy(1, [entry('uptime')]), { now: NOW });
    const net = loadNetwork(fx.dir, NOW);
    expect(net.policy?.version).toBe(1);
    expect(net.problems).toEqual([]);
  });

  it('a stale refusal leaves no generation file behind', () => {
    installPolicy(fx.dir, fx.policy(1, [entry('uptime')]), { now: NOW });
    expect(() => installPolicy(fx.dir, fx.policy(1, [entry('df')]), { now: NOW })).toThrow(/rollback|stale/);
    expect(names().some((n) => n.startsWith('policy-store'))).toBe(false);
  });
});
