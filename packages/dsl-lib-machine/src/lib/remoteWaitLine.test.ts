import { describe, expect, it } from 'vitest';
import { remoteWaitLine, type RemoteWaitInput } from './remoteWaitLine.js';

const peer = (name: string) => ({ uuid: `uuid-${name}`, name });
const base = (over: Partial<RemoteWaitInput> = {}): RemoteWaitInput => ({ peers: [peer('thinkcentre'), peer('mac-m2')], answered: [], loadedAt: null, pulling: true, asked: false, slow: false, failed: false, every: 15, ...over });

describe('remoteWaitLine: what the page says about the requests of the other machines', () => {
  it('says nothing about others when this machine has no peer', () => {
    expect(remoteWaitLine(base({ peers: [] }))).toBeNull();
  });

  it('first load: names what is read and on which machines (1, 2, 3 peers)', () => {
    expect(remoteWaitLine(base({ peers: [peer('a')] }))).toBe('Reading the requests held on a...');
    expect(remoteWaitLine(base())).toBe('Reading the requests held on thinkcentre and mac-m2...');
    expect(remoteWaitLine(base({ peers: [peer('a'), peer('b'), peer('c')] }))).toBe('Reading the requests held on a, b and c...');
  });

  it('first load: a count beyond 3 peers', () => {
    expect(remoteWaitLine(base({ peers: ['a', 'b', 'c', 'd', 'e'].map(peer) }))).toBe('Reading the requests held on 5 other machines...');
  });

  it('first load: the peers that answered are no longer named, and the count follows', () => {
    expect(remoteWaitLine(base({ answered: ['uuid-thinkcentre'] }))).toBe('Reading the requests held on mac-m2...');
    expect(remoteWaitLine(base({ peers: ['a', 'b', 'c', 'd', 'e'].map(peer), answered: ['uuid-a', 'uuid-b'] }))).toBe('Reading the requests held on c, d and e...');
  });

  it('a slow read names the peers still awaited, with the cause to expect', () => {
    expect(remoteWaitLine(base({ slow: true, answered: ['uuid-mac-m2'] }))).toBe('Still waiting for thinkcentre (slow or unreachable).');
    expect(remoteWaitLine(base({ slow: true }))).toBe('Still waiting for thinkcentre and mac-m2 (slow or unreachable).');
    expect(remoteWaitLine(base({ peers: ['a', 'b', 'c', 'd', 'e'].map(peer), slow: true }))).toBe('Still waiting for 5 machines (slow or unreachable).');
  });

  it('refresh: the previous result stays dated, then the reading hint (asked by the person)', () => {
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', asked: true }))).toBe('Updated 12:00:00. Reading the requests held on thinkcentre and mac-m2...');
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', asked: true, slow: true, answered: ['uuid-mac-m2'] }))).toBe('Updated 12:00:00. Still waiting for thinkcentre (slow or unreachable).');
  });

  it('a background pull with a previous result changes nothing on the line', () => {
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', asked: false, slow: true }))).toBe('Updated 12:00:00, every 15 s');
  });

  it('at rest: when the requests were read', () => {
    expect(remoteWaitLine(base({ loadedAt: '12:00:00', pulling: false }))).toBe('Updated 12:00:00, every 15 s');
  });

  it('no result yet, no pull running and the pull failed: no "Reading" that never ends (the failure is told elsewhere)', () => {
    expect(remoteWaitLine(base({ pulling: false, failed: true }))).toBeNull();
  });
});
