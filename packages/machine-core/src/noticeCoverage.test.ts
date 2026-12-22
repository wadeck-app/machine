import { describe, expect, it } from 'vitest';
import { dropCoveredNotices, mayClearWith } from './noticeCoverage.js';
import type { PolicyBody, PolicyEntry } from './policy.js';
import type { StoredNotice } from './requestNotice.js';

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const OTHER = '33333333-3333-4333-8333-333333333333';
const PEER = '22222222-2222-4222-8222-222222222222';
const PEER2 = '44444444-4444-4444-8444-444444444444';
const KEY = 'k'.repeat(16);

const body = (defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 5,
  target: TARGET,
  version: 3,
  baseVersion: 2,
  adminKeyId: KEY,
  issuedAt: NOW,
  notBefore: NOW - 60,
  notAfter: NOW + 3600,
  defaults,
  peers: {},
  ...over,
});

let n = 0;
const notice = (over: Partial<StoredNotice> = {}): StoredNotice => ({
  machine: TARGET,
  machineName: 'box',
  receivedAt: NOW - 10,
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  peer: PEER,
  peerName: 'agent',
  shell: 'sh',
  command: 'ls -la',
  commandTruncated: false,
  state: 'refused',
  deadline: null,
  ts: NOW - 10,
  ...over,
});

const drop = (list: StoredNotice[], policy: PolicyBody) => dropCoveredNotices(list, policy, NOW);

describe('dropCoveredNotices', () => {
  it('drops the refused notice of the target whose exact shell and command an entry allows, keeps the others', () => {
    const covered = notice();
    const otherCommand = notice({ command: 'rm -rf /tmp/x' });
    const otherShell = notice({ shell: 'bash' });
    const result = drop([covered, otherCommand, otherShell], body([{ shell: 'sh', command: 'ls -la' }]));
    expect(result.removed).toEqual([covered]);
    expect(result.list).toEqual([otherCommand, otherShell]);
  });

  it('keeps the notices of another machine, even when the command is allowed', () => {
    const foreign = notice({ machine: OTHER });
    expect(drop([foreign], body([{ shell: 'sh', command: 'ls -la' }]))).toEqual({ list: [foreign], removed: [] });
  });

  it('never drops a held notice', () => {
    const live = notice({ state: 'held', deadline: NOW + 300 });
    expect(drop([live], body([{ shell: 'sh', command: 'ls -la' }]))).toEqual({ list: [live], removed: [] });
  });

  it('matches a typed entry the way the target does', () => {
    const ok = notice({ command: 'git log -n 5' });
    const bad = notice({ command: 'git log -n 500' });
    const result = drop([ok, bad], body([{ shell: 'sh', template: 'git log -n <n:int(1,50)>' }], { v: 2 }));
    expect(result.removed).toEqual([ok]);
    expect(result.list).toEqual([bad]);
  });

  it('uses the list of the caller: an own list replaces the default', () => {
    const a = notice({ peer: PEER });
    const b = notice({ peer: PEER2 });
    const result = drop([a, b], body([{ shell: 'sh', command: 'ls -la' }], { peers: { [PEER2]: [{ shell: 'sh', command: 'pwd' }] } }));
    expect(result.removed).toEqual([a]);
    expect(result.list).toEqual([b]);
  });

  it('keeps a notice the policy blocks (a deny beats an allow)', () => {
    const blocked = notice();
    const policy = body([{ shell: 'sh', command: 'ls -la' }], { v: 4, deny: [{ shell: 'sh', command: 'ls -la' }] });
    expect(drop([blocked], policy)).toEqual({ list: [blocked], removed: [] });
  });

  it('keeps a notice whose only matching entry is expired', () => {
    const stale = notice();
    const policy = body([{ shell: 'sh', command: 'ls -la', limits: { expiresAt: NOW - 1 } }]);
    expect(drop([stale], policy)).toEqual({ list: [stale], removed: [] });
  });

  it('keeps a notice whose command was truncated: the text is not the whole command', () => {
    const cut = notice({ commandTruncated: true });
    expect(drop([cut], body([{ shell: 'sh', command: 'ls -la' }]))).toEqual({ list: [cut], removed: [] });
  });

  it('expands command aliases on both sides', () => {
    const viaAlias = notice({ command: '<@sbx> ps' });
    const policy = body([{ shell: 'sh', command: '/usr/bin/sbx ps' }], { aliases: [{ name: 'sbx', text: '/usr/bin/sbx' }] });
    expect(drop([viaAlias], policy).removed).toEqual([viaAlias]);
  });

  it('judges a cmd or ps command with the windows rules and the others with the posix rules', () => {
    const win = notice({ shell: 'cmd', command: 'dir C:\\work' });
    expect(drop([win], body([{ shell: 'cmd', command: 'dir C:\\work' }])).removed).toEqual([win]);
  });

  it('an empty list or a policy without entries changes nothing', () => {
    expect(drop([], body([]))).toEqual({ list: [], removed: [] });
    const a = notice();
    expect(drop([a], body([]))).toEqual({ list: [a], removed: [] });
  });
});

describe('mayClearWith', () => {
  const delivered = body([], { version: 4 });

  it('accepts the acknowledged policy when it is the very version that is recorded for the machine', () => {
    expect(mayClearWith(delivered, body([], { version: 4 }))).toEqual({ ok: true });
  });

  it('refuses when a NEWER version is recorded: the acknowledged one is not the latest, the newer one may never have reached the target', () => {
    expect(mayClearWith(delivered, body([], { version: 5 }))).toEqual({
      ok: false,
      reason: 'the policy version 4 that was delivered is not the latest one signed here (version 5): the stored request notices were left as they are, dismiss them on the Requests page or deliver the latest policy',
    });
  });

  it('refuses when no record exists to compare with (nothing proves the delivered one is the latest)', () => {
    expect(mayClearWith(delivered, undefined)).toEqual({
      ok: false,
      reason: 'no recorded policy for this machine to compare the delivered version 4 with: the stored request notices were left as they are, dismiss them on the Requests page',
    });
  });

  it('refuses an OLDER record or a record of another machine (inconsistent: never cleared on a guess)', () => {
    expect(mayClearWith(delivered, body([], { version: 3 })).ok).toBe(false);
    expect(mayClearWith(delivered, body([], { version: 4, target: OTHER })).ok).toBe(false);
  });
});
