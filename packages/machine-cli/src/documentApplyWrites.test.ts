import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { authorize, type OpItem, type PolicyEntry } from '@wadeck-app/machine-core';
import { createDocumentApplier, type DocumentApplier } from './documentApply.js';
import { readMachine } from './identity.js';
import { installPolicy, loadNetwork } from './network.js';
import { NOW, block, entry, makeStoreFixture, rm, type StoreFixture } from './policyStoreFixture.js';
import { readOpStatusView } from './opStatusView.js';

// MACH-239 steps 1 and 2 on the real file system: a format 2 op is admitted by the ONE applier into the convergent write store, and the loader composes
// base + retained restrictions + writes into the policy a command is authorized against.

const PEER = '22222222-2222-4222-8222-222222222222';
const dirs: StoreFixture[] = [];
afterEach(() => {
  for (const f of dirs.splice(0)) rmSync(f.dir, { recursive: true, force: true });
});

const put = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'put', expanded: text, ...over });

function machine(base: PolicyEntry[] | null = [entry('a')], policyOver: Parameters<StoreFixture['policy']>[2] = {}) {
  const fx = makeStoreFixture();
  dirs.push(fx);
  if (base !== null) {
    installPolicy(fx.dir, fx.policy(1, base, policyOver), { now: NOW });
  }
  let installed = 0;
  const applier = (now = NOW): DocumentApplier => createDocumentApplier({ configDir: fx.dir, self: readMachine(fx.dir), now: () => now, onInstalled: () => void installed++ });
  const send = (items: OpItem[], at = NOW, now = at, id?: string) => applier(now)(fx.document('policy-op', fx.op(items, { now: at, ...(id === undefined ? {} : { id }) }), { now }));
  const policy = (now = NOW) => loadNetwork(fx.dir, now).policy;
  const commands = (now = NOW): string[] => (policy(now)?.defaults ?? []).map((e) => e.command ?? e.template ?? '').sort();
  const allowed = (command: string, now = NOW): boolean => {
    const p = policy(now);
    return p !== undefined && authorize(p, PEER, { shell: 'sh', command }, now, () => 0, 'admin', undefined, 'posix').allowed;
  };
  return { fx, applier, send, policy, commands, allowed, installs: () => installed };
}

describe('a format 2 op through the applier', () => {
  it('is admitted, tells the daemon, and the command is authorized (base entries stay)', () => {
    const m = machine();
    expect(m.allowed('uptime')).toBe(false);
    expect(m.send([put('uptime')])).toMatchObject({ status: 'installed', kind: 'policy-op' });
    expect(m.installs()).toBe(1);
    expect(m.commands()).toEqual(['a', 'uptime']);
    expect(m.allowed('uptime')).toBe(true);
    expect(m.policy()?.version).toBe(1);
  });

  it('works on a machine that never had a whole policy (empty skeleton, no read, no first policy)', () => {
    const m = machine(null);
    expect(m.policy()).toBeUndefined();
    expect(m.send([put('uptime')])).toMatchObject({ status: 'installed' });
    expect(m.allowed('uptime')).toBe(true);
    expect(m.allowed('reboot')).toBe(false);
  });

  it('the same document again is already-installed', () => {
    const m = machine();
    const doc = m.fx.document('policy-op', m.fx.op([put('uptime')]));
    m.applier()(doc);
    expect(m.applier()(doc)).toMatchObject({ status: 'already-installed' });
  });

  it('a date more than 120 s ahead of this machine is REFUSED clock-ahead (not deferred), with the fix', () => {
    const m = machine();
    const r = m.send([put('uptime')], NOW + 300, NOW);
    expect(r).toMatchObject({ status: 'refused', reason: 'clock-ahead' });
    expect(r.status === 'refused' && r.message).toMatch(/fix the clock/);
    expect(m.allowed('uptime')).toBe(false);
  });

  it('a whole DOCUMENT dated more than 120 s ahead is deferred not-yet-valid by the envelope check (every kind, today); the op is never admitted early, so it cannot beat a legit write before its time', () => {
    const m = machine();
    const op = m.fx.op([put('uptime')], { now: NOW + 300 });
    expect(m.applier()(m.fx.document('policy-op', op, { now: NOW + 300 }))).toMatchObject({ status: 'deferred', reason: 'not-yet-valid' });
    expect(m.allowed('uptime')).toBe(false);
    // Once the clock of this machine reaches it, it is admitted and its date is then within the allowed skew.
    expect(m.applier(NOW + 300)(m.fx.document('policy-op', op, { now: NOW + 300 }))).toMatchObject({ status: 'installed' });
  });

  it('a later restriction (format 1 remove) beats the allow, an earlier one does not', () => {
    const later = machine();
    later.send([put('uptime')], NOW);
    expect(later.send([rm('uptime')], NOW + 100)).toMatchObject({ status: 'installed' });
    expect(later.allowed('uptime', NOW + 100)).toBe(false);
    const earlier = machine();
    earlier.send([rm('uptime')], NOW - 100, NOW);
    earlier.send([put('uptime')], NOW);
    expect(earlier.allowed('uptime')).toBe(true);
  });

  it('whatever the order of arrival, allow then remove ends in the same state (both orders, same clock)', () => {
    const a = machine();
    a.send([put('uptime')], NOW);
    a.send([rm('uptime')], NOW + 100, NOW + 100);
    const b = machine();
    // The remove arrives first (the machine was asleep when the allow was signed), then the allow.
    b.send([rm('uptime')], NOW + 100, NOW + 100);
    b.send([put('uptime')], NOW, NOW + 100);
    expect(a.commands(NOW + 100)).toEqual(b.commands(NOW + 100));
    expect(b.allowed('uptime', NOW + 100)).toBe(false);
  });

  it('the same two in the other timing: remove first in time, allow later: the command ends allowed in both orders', () => {
    const a = machine();
    a.send([rm('uptime')], NOW - 100, NOW);
    a.send([put('uptime')], NOW, NOW);
    const b = machine();
    b.send([put('uptime')], NOW, NOW);
    b.send([rm('uptime')], NOW - 100, NOW);
    expect(a.commands()).toEqual(b.commands());
    expect(a.allowed('uptime')).toBe(true);
  });

  it('a later whole policy that does not list the command does not remove the write, and one that lists a removed command does not bring it back', () => {
    const m = machine();
    m.send([put('uptime'), put('x')]);
    m.send([{ list: 'defaults', shell: 'sh', text: 'x', action: 'remove', expanded: 'x' }, put('y')], NOW + 50, NOW + 50);
    installPolicy(m.fx.dir, m.fx.policy(2, [entry('b'), entry('x')], { baseVersion: 1 }), { now: NOW + 60 });
    expect(m.commands(NOW + 60)).toEqual(['b', 'uptime', 'y']);
  });

  it('a block write refuses the command even when it is allowed, and an unblock write lifts a block of the base', () => {
    const m = machine([entry('reboot')], { deny: [{ shell: 'sh', command: 'halt' }] });
    expect(m.allowed('reboot')).toBe(true);
    m.send([block('reboot'), put('z')], NOW);
    expect(m.allowed('reboot')).toBe(false);
    m.send([{ list: 'deny', shell: 'sh', text: 'halt', action: 'remove', expanded: 'halt' }], NOW + 10, NOW + 10);
    expect(m.policy(NOW + 10)?.deny).toEqual([{ shell: 'sh', command: 'reboot' }]);
  });

  it('a damaged write store refuses every command with a [fail] problem naming the file (no silent fallback to the base)', () => {
    const m = machine();
    m.send([put('uptime')]);
    const file = join(m.fx.dir, readdirSync(m.fx.dir).find((n) => /^write-store\.\d{10}\.json$/.test(n)) as string);
    writeFileSync(file, '{broken');
    const net = loadNetwork(m.fx.dir, NOW);
    expect(net.policy).toBeUndefined();
    expect(net.problems.join('\n')).toMatch(/\[fail\].*write-store\.0000000001\.json/s);
    expect(m.allowed('a')).toBe(false);
  });

  it('a write whose op was edited on disk does not verify: the store is unusable, never partly read', () => {
    const m = machine();
    m.send([put('uptime')]);
    const name = readdirSync(m.fx.dir).find((n) => /^write-store\.\d{10}\.json$/.test(n)) as string;
    const file = join(m.fx.dir, name);
    // The same bytes with another command (what an attacker with file access would try): the mirror digest and the signature both refuse it.
    const text = readFileSync(file, 'utf8').replaceAll('uptime', 'reboot');
    writeFileSync(file, text);
    expect(loadNetwork(m.fx.dir, NOW).policy).toBeUndefined();
  });

  it('a state that would exceed the deny cap is DEFERRED deny-list-full and writes nothing', () => {
    const deny = Array.from({ length: 50 }, (_, i) => ({ shell: 'sh' as const, command: `blocked${i}` }));
    const m = machine([entry('a')], { deny });
    const r = m.send([put('x'), block('one-more')]);
    expect(r).toMatchObject({ status: 'deferred', reason: 'deny-list-full' });
    expect(readdirSync(m.fx.dir).filter((n) => n.startsWith('write-store.'))).toEqual([]);
  });

  it('op-status: admitted, then shadowed by a later remove, and refused ones are said', () => {
    const m = machine();
    const first = m.fx.op([put('uptime')], { now: NOW });
    m.applier()(m.fx.document('policy-op', first));
    expect(readOpStatusView(m.fx.dir).writes).toEqual(expect.arrayContaining([{ id: first.body.id, state: 'admitted' }]));
    m.send([{ list: 'defaults', shell: 'sh', text: 'uptime', action: 'remove', expanded: 'uptime' }, put('y')], NOW + 10, NOW + 10);
    expect(readOpStatusView(m.fx.dir).writes).toEqual(expect.arrayContaining([{ id: first.body.id, state: 'shadowed' }]));
    m.send([put('late')], NOW + 900, NOW);
    expect(readOpStatusView(m.fx.dir).writes?.some((w) => w.state === 'refused:clock-ahead')).toBe(true);
  });
});
