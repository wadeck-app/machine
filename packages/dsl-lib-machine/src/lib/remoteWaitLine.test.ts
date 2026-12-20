import { describe, expect, it } from 'vitest';
import { remoteWaitLine, skippedLine, type RemoteWaitInput } from './remoteWaitLine.js';

const peer = (name: string) => ({ uuid: `uuid-${name}`, name });
const base = (over: Partial<RemoteWaitInput> = {}): RemoteWaitInput => ({ peers: [peer('thinkcentre'), peer('mac-m2')], answered: [], loadedAt: null, pulling: true, asked: false, slow: false, failed: false, ...over });

describe('remoteWaitLine: what the page says about the requests of the other machines', () => {
  it('says nothing about others when this machine has no peer', () => {
    expect(remoteWaitLine(base({ peers: [] }))).toBeNull();
  });

  it('first load: names what is read and on which machines (1, 2, 3 peers)', () => {
    expect(remoteWaitLine(base({ peers: [peer('a')] }))).toBe('Reading a...');
    expect(remoteWaitLine(base())).toBe('Reading thinkcentre and mac-m2...');
    expect(remoteWaitLine(base({ peers: [peer('a'), peer('b'), peer('c')] }))).toBe('Reading a, b and c...');
  });

  it('first load: a count beyond 3 peers', () => {
    expect(remoteWaitLine(base({ peers: ['a', 'b', 'c', 'd', 'e'].map(peer) }))).toBe('Reading 5 machines...');
  });

  it('first load: the peers that answered are no longer named, and the count follows', () => {
    expect(remoteWaitLine(base({ answered: ['uuid-thinkcentre'] }))).toBe('Reading mac-m2...');
    expect(remoteWaitLine(base({ peers: ['a', 'b', 'c', 'd', 'e'].map(peer), answered: ['uuid-a', 'uuid-b'] }))).toBe('Reading c, d and e...');
  });

  it('a slow read names the peers still awaited, with the cause to expect', () => {
    expect(remoteWaitLine(base({ slow: true, answered: ['uuid-mac-m2'] }))).toBe('thinkcentre is slow to answer.');
    expect(remoteWaitLine(base({ slow: true }))).toBe('thinkcentre and mac-m2 are slow to answer.');
    expect(remoteWaitLine(base({ peers: ['a', 'b', 'c', 'd', 'e'].map(peer), slow: true }))).toBe('5 machines are slow to answer.');
  });

  it('refresh: no dated prefix any more (the time is the tooltip of the Refresh button), only the reading hint', () => {
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', asked: true }))).toBe('Reading thinkcentre and mac-m2...');
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', asked: true, slow: true, answered: ['uuid-mac-m2'] }))).toBe('thinkcentre is slow to answer.');
  });

  it('a slow background pull with a previous result says who is awaited (the line stays only while loading or slow)', () => {
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', asked: false, slow: true }))).toBe('thinkcentre and mac-m2 are slow to answer.');
  });

  it('a fast background pull with a previous result says nothing', () => {
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', asked: false, slow: false }))).toBeNull();
  });

  it('at rest: nothing (no "Updated HH:MM:SS, every 15 s" line in the steady state)', () => {
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', pulling: false }))).toBeNull();
  });

  it('every peer answered while the result is being stored: nothing left to wait for', () => {
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', asked: true, answered: ['uuid-thinkcentre', 'uuid-mac-m2'] }))).toBeNull();
  });

  it('no result yet, no pull running and the pull failed: no "Reading" that never ends (the failure is told elsewhere)', () => {
    expect(remoteWaitLine(base({ pulling: false, failed: true }))).toBeNull();
  });
});

describe('skippedLine: the machines the timer did not ask', () => {
  it('says nothing when none was held back', () => {
    expect(skippedLine([])).toBeNull();
  });

  it('names the offline machine and what to do', () => {
    expect(skippedLine([{ name: 'pc-wfollonier' }])).toBe('pc-wfollonier is offline, not asked automatically: Refresh tries it.');
    expect(skippedLine([{ name: 'a' }, { name: 'b' }])).toBe('a and b are offline, not asked automatically: Refresh tries them.');
  });
});
