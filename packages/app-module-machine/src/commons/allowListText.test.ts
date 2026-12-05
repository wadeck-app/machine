import { describe, expect, it } from 'vitest';
import { candidateAllowListText, selfAllowListText, PEERS_NOT_REPORTED } from './allowListText.js';

// Policy mode exposure (decisions 135 and 137, release R1): the words of the pages for the allow list of a machine.
describe('candidateAllowListText (what a candidate declared with its candidacy, unsigned)', () => {
  it('admin and local are said as they are', () => {
    expect(candidateAllowListText('admin', false)).toBe('admin');
    expect(candidateAllowListText('local', false)).toBe('local');
  });
  it('no value is "not declared", an unusable one says why', () => {
    expect(candidateAllowListText(undefined, false)).toBe('not declared');
    expect(candidateAllowListText(undefined, true)).toBe('not declared (the relay sent an unusable value)');
  });
});

describe('selfAllowListText and the peers', () => {
  it('this machine always knows its own mode', () => {
    expect(selfAllowListText('local')).toBe('local');
    expect(selfAllowListText('admin')).toBe('admin');
  });
  it('a peer is "not reported" with a reason that says it is a missing feature, not a fault', () => {
    expect(PEERS_NOT_REPORTED.cell).toBe('not reported');
    expect(PEERS_NOT_REPORTED.reason).toMatch(/does not publish/);
    expect(PEERS_NOT_REPORTED.reason).toMatch(/machine status/);
  });
});
