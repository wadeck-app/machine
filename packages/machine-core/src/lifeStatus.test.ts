import { describe, expect, it } from 'vitest';
import { LIFE_STATES, lifeLabel, lifeWord } from './lifeStatus.js';

// The life of a request, once: the page chip and `machine requests` print these words (allow-flow-ux.md, vocabulary target, decision Q1).

describe('lifeWord', () => {
  it('has the words of the spec, in the order of the life', () => {
    expect(LIFE_STATES.map((s) => lifeWord(s))).toEqual(['Waiting', 'Signed', 'Delivered', 'Installed', 'Not delivered', 'Denied', 'Expired', 'Failed', 'Partly allowed', 'Refused', 'Answered']);
  });
});

describe('lifeLabel', () => {
  it('a state without detail is its word', () => {
    expect(lifeLabel({ state: 'waiting' })).toBe('Waiting');
    expect(lifeLabel({ state: 'installed' })).toBe('Installed');
  });

  it('Not delivered and Failed carry their cause', () => {
    expect(lifeLabel({ state: 'not-delivered', cause: 'thinkcentre is offline' })).toBe('Not delivered: thinkcentre is offline');
    expect(lifeLabel({ state: 'failed', cause: 'wrong passphrase' })).toBe('Failed: wrong passphrase');
  });

  it('Not delivered and Failed without a cause are refused: a status without its cause is the dead end the spec removes', () => {
    expect(() => lifeLabel({ state: 'not-delivered' })).toThrow(/cause/);
    expect(() => lifeLabel({ state: 'failed', cause: '' })).toThrow(/cause/);
  });

  it('a set shows how many entries are allowed', () => {
    expect(lifeLabel({ state: 'partly-allowed', done: 2, of: 6 })).toBe('Partly allowed (2 of 6)');
    expect(() => lifeLabel({ state: 'partly-allowed' })).toThrow(/of/);
    expect(() => lifeLabel({ state: 'partly-allowed', done: 7, of: 6 })).toThrow(/of/);
  });
});
