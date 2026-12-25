import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RemoteRequests } from './useRemoteRequests.js';
import { useNetworkMachines } from './useNetworkMachines.js';

const THINK = { uuid: 'u-think', name: 'thinkcentre' };
const MAC = { uuid: 'u-mac', name: 'mac-m2' };
const PC = { uuid: 'u-pc', name: 'pc-wfollonier' };
const remote = (over: Partial<RemoteRequests>): RemoteRequests => ({ loaded: null, pulling: true, retrying: [], retry: () => undefined, reading: true, asked: true, answered: [], slow: false, readOnce: false, skipped: [], pinNeeded: false, enterPin: () => undefined, error: null, unlocked: false, refresh: () => undefined, unlockAndPull: async () => undefined, ...over });
const loadingOf = (over: Partial<RemoteRequests>): Record<string, boolean | undefined> => {
  const { result } = renderHook(() => useNetworkMachines({ peers: [THINK, MAC, PC], reachability: { 'u-pc': { state: 'not-direct', text: 'offline' } }, remoteState: remote(over), held: {} }));
  return Object.fromEntries(result.current.machines.map((m) => [m.name, m.loading]));
};

// The chips of the Machines row: each machine being read loads until it answered or failed; an offline or a skipped machine is not asked.
describe('useNetworkMachines: the loading of each machine comes from the per-peer state of the pull', () => {
  it('a person\'s Refresh: every machine asked loads at once, the offline one does not', () => {
    expect(loadingOf({})).toEqual({ thinkcentre: true, 'mac-m2': true, 'pc-wfollonier': false });
  });

  it('a machine that answered (or failed) stops loading, the others go on', () => {
    expect(loadingOf({ answered: ['u-think'] })).toEqual({ thinkcentre: false, 'mac-m2': true, 'pc-wfollonier': false });
  });

  it('a machine the timer did not ask never loads', () => {
    expect(loadingOf({ asked: false, skipped: [{ uuid: 'u-mac', name: 'mac-m2' }] })['mac-m2']).toBe(false);
    expect(loadingOf({ skipped: [{ uuid: 'u-mac', name: 'mac-m2' }] })['mac-m2']).toBe(false);
  });

  it('no pull running: nothing loads', () => {
    expect(loadingOf({ pulling: false, reading: false })).toEqual({ thinkcentre: false, 'mac-m2': false, 'pc-wfollonier': false });
  });
});
