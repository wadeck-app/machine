import { describe, expect, it } from 'vitest';
import { DOMAINS_BEFORE_THE_LIST, SIGNER_DOMAINS } from '@wadeck-app/machine-webcrypto';
import { OUTDATED_SCENARIO_VERSION, scenarioBehavior } from './signerRoute.js';
import { FAKE_EXTENSION_VERSION } from './fakePort.js';

// What the fake extension of a dev scenario reports: current by default, an older build when the scenario says `outdated` (read at every call, so flipping it and pressing Check again re-reads).

describe('scenarioBehavior', () => {
  it('current: the whole list of the page, the current version', () => {
    expect(scenarioBehavior({ mode: 'present' })).toEqual({ extVersion: FAKE_EXTENSION_VERSION, domains: [...SIGNER_DOMAINS], signs: undefined, clockBound: true });
  });

  it('unpaired: the fake is installed but not paired with the page (the Pair button of the Machine page)', () => {
    expect(scenarioBehavior({ mode: 'present', unpaired: true })).toMatchObject({ paired: false, extVersion: FAKE_EXTENSION_VERSION });
    expect(scenarioBehavior({ mode: 'present' })).not.toHaveProperty('paired');
  });

  it('outdated: no list (a build older than the field), it signs only the old domains, an older version', () => {
    expect(scenarioBehavior({ mode: 'present', outdated: true })).toEqual({ extVersion: OUTDATED_SCENARIO_VERSION, domains: undefined, signs: [...DOMAINS_BEFORE_THE_LIST], clockBound: true });
  });

  it('noClockBound: the current build and the whole list, but the status carries no clockBound (an extension older than MACH-240 only)', () => {
    expect(scenarioBehavior({ mode: 'present', noClockBound: true })).toEqual({ extVersion: FAKE_EXTENSION_VERSION, domains: [...SIGNER_DOMAINS], signs: undefined, clockBound: false });
    // Always explicit: the fake of a scenario is reused when the dock switches scenario, a flag left behind would stay.
    expect(scenarioBehavior({ mode: 'present' }).clockBound).toBe(true);
  });
});
