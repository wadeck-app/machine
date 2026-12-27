import { describe, expect, it } from 'vitest';
import { adminTargetModeVerdict } from './adminTargetMode.js';

// MACH-168 (b): what an admin machine does before it asks its passphrase to sign a policy for ANOTHER machine, from what it knows of that machine's allow list mode.
// A policy signed with the admin key is refused by a machine in mode `local` (hard rule 4, T-38 (d)): the signature would be wasted and silent.

const NOW = 1_800_000_000;
const base = { machine: 'laptop', command: 'admin allow', local: '`machine policy allow -- <command>`', now: NOW };

describe('adminTargetModeVerdict', () => {
  it('mode admin: nothing to say', () => {
    expect(adminTargetModeVerdict({ ...base, known: { mode: 'admin', seenAt: NOW - 5, source: 'machine requests' } })).toEqual({ kind: 'ok' });
  });

  it('mode local: refused BEFORE any passphrase, with the cause, where it was read, and both fixes (decide on that machine, or give the list back)', () => {
    const v = adminTargetModeVerdict({ ...base, known: { mode: 'local', seenAt: NOW - 3600, source: 'machine requests' } });
    expect(v.kind).toBe('refuse');
    if (v.kind !== 'refuse') {
      return;
    }
    expect(v.cause).toContain('laptop manages its own allow list (policy mode local, read by');
    expect(v.cause).toContain('would refuse');
    expect(v.cause).toContain('machine requests');
    expect(v.cause).toContain('1 h ago');
    expect(v.fix).toContain('on laptop itself: `machine policy allow -- <command>` (the local passphrase)');
    expect(v.fix).toContain('machine policy allow');
    expect(v.fix).toContain('machine policy delegate');
    expect(v.fix).toContain('machine requests laptop');
    expect(v.fix).not.toContain('machine admin allow');
    expect(`${v.cause} ${v.fix}`).toContain('Nothing was signed');
  });

  it('unknown mode: a warning naming the cause of the doubt and the one command that settles it, never a refusal', () => {
    const v = adminTargetModeVerdict({ ...base, known: undefined });
    expect(v.kind).toBe('warn');
    if (v.kind !== 'warn') {
      return;
    }
    expect(v.text).toContain('[warn]');
    expect(v.text).toContain('does not know whether laptop manages its own allow list');
    expect(v.text).toContain('machine requests laptop');
  });

  it('a mode written in the future of this clock is shown as read just now, never a negative age', () => {
    const v = adminTargetModeVerdict({ ...base, known: { mode: 'local', seenAt: NOW + 500, source: 'machine requests' } });
    expect(v.kind === 'refuse' && v.cause).toContain('just now');
  });
});
