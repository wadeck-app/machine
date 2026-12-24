import { describe, expect, it } from 'vitest';
import { blockedReason, localSetCommands } from './blockedAllow.js';

describe('what a row says when Allow cannot work on this page', () => {
  it('a machine that manages its own allow list: the plain reason names the machine and the place to approve', () => {
    expect(blockedReason({ machine: 'pc-wfollonier', nextCommand: 'machine policy allow --shell cmd -- "machine status"', nextWhere: 'Run it on pc-wfollonier: it manages its own allow list and asks its local passphrase.' })).toBe('pc-wfollonier manages its own allow list: approve it on that machine.');
  });

  it('no admin key here: the reason is the sentence of the backend (run it on the admin machine)', () => {
    const nextWhere = 'Run it on the admin machine (the one that holds the admin key): it allows the command for every peer.';
    expect(blockedReason({ machine: 'midgard2', nextCommand: 'machine admin allow midgard2 --shell sh -- df -h', nextWhere })).toBe(nextWhere);
  });

  it('no sentence from the backend (older module): a generic one that still says where to go, never an empty reason', () => {
    expect(blockedReason({ machine: 'midgard2', nextCommand: 'machine admin allow midgard2 --shell sh -- df -h', nextWhere: '' })).toBe('This page cannot sign for midgard2: run the command below in a terminal on the admin machine.');
  });
});

describe('the commands that decide a set on the machine that manages its own list', () => {
  it('approve everything, or refuse, with the set id and nothing to fill in', () => {
    expect(localSetCommands('5e7a0020-aaaa-bbbb')).toEqual({ approve: 'machine policy allow-set 5e7a0020 --all-entries', refuse: 'machine policy deny-set 5e7a0020' });
  });
});
