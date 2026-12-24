import { describe, expect, it } from 'vitest';
import { allowOffReason, BAR_ALLOW_OFF, BAR_DENY_OFF } from './allowOffReason.js';

// MACH-204: every greyed-out Allow says, in plain words, what to do. No internal term (batch, renewal, ended request, policy mode).

const base = { expired: false, isSet: false, canAllow: true, to: 'thinkcentre', allowOff: '' };
const BANNED = /batch|renewal|policy mode|selection:/i;

describe('allowOffReason', () => {
  it('a request whose time ran out: says nobody waits any more', () => {
    expect(allowOffReason({ ...base, expired: true, src: { kind: 'held' } })).toBe('This request is over: nobody is waiting for an answer any more.');
  });
  it('a set that expired: the caller sends it again', () => {
    expect(allowOffReason({ ...base, expired: true, isSet: true, src: { kind: 'set' } })).toBe('This set expired on thinkcentre: the caller has to send it again.');
  });
  it('a machine that manages its own allow list: approve it there', () => {
    expect(allowOffReason({ ...base, canAllow: false, src: { kind: 'held', row: { nextCommand: 'machine policy allow --shell sh -- df', nextWhere: '' } } })).toBe('thinkcentre manages its own allow list: approve it on that machine.');
  });
  it('a set of such a machine', () => {
    expect(allowOffReason({ ...base, canAllow: false, isSet: true, src: { kind: 'set', item: { noAdminCommand: true, allowNote: 'long jargon' } } })).toBe('thinkcentre manages its own allow list: approve this set on that machine.');
  });
  it('a machine this page cannot sign for: what the backend says about where to run it', () => {
    expect(allowOffReason({ ...base, canAllow: false, src: { kind: 'refused', row: { nextCommand: 'machine admin allow x -- df', nextWhere: 'Run it on the admin machine.' } } })).toBe('Run it on the admin machine.');
  });
  it('a set with nothing ticked: tick a command in its open row', () => {
    expect(allowOffReason({ ...base, isSet: true, src: { kind: 'set', item: {} } })).toBe('Open this set and tick the commands to allow.');
  });
  it('the bar texts name what to do, with no internal term', () => {
    expect(BAR_ALLOW_OFF).toBe('Select a request that is still waiting, or open a set and tick its commands.');
    expect(BAR_DENY_OFF).toBe('Select a request that somebody is still waiting for.');
    for (const t of [BAR_ALLOW_OFF, BAR_DENY_OFF]) expect(t).not.toMatch(BANNED);
  });
});
