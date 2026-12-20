import type { AllowSetAck } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { nextStep } from './batchAllow.js';

const ack = (state: string, entries: string[]) => ({ state, entries: entries.map((st, i) => ({ index: i + 1, state: st })) }) as unknown as AllowSetAck;

describe('nextStep of an expired set', () => {
  it('says nothing is left to do when every command is allowed now, whatever the set did', () => {
    expect(nextStep('thinkcentre', ack('expired', ['allowed', 'already-allowed']))).toMatch(/all 2 commands are allowed there now.*nothing more to do/);
  });

  it('still says to send the manifest again when a command is not allowed', () => {
    expect(nextStep('thinkcentre', ack('expired', ['allowed', 'expired']))).toMatch(/send the manifest again/);
  });
});
