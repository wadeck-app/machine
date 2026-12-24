import { describe, expect, it } from 'vitest';
import { carryAckOutcomeOf } from './carryAckOutcome.js';

// carriers.md D-C14: a carrier drops its copy on an ack, so only a document that VERIFIED and is in force is acked.
describe('carryAckOutcomeOf (D-C14)', () => {
  it('acks installed and already-installed (an op duplicate or covered is already-installed)', () => {
    expect(carryAckOutcomeOf('installed')).toBe('installed');
    expect(carryAckOutcomeOf('already-installed')).toBe('already-installed');
  });

  it('acks the replay of a handled id as superseded (its effect is in force)', () => {
    expect(carryAckOutcomeOf('already-installed', { replayed: true })).toBe('superseded');
    expect(carryAckOutcomeOf('installed', { replayed: true })).toBe('superseded');
  });

  it.each(['deferred', 'waiting', 'refused', 'unverified', 'unopenable', 'error', 'not-enrolled', 'blocked'])('never acks %s', (status) => {
    expect(carryAckOutcomeOf(status)).toBeUndefined();
    expect(carryAckOutcomeOf(status, { replayed: true })).toBeUndefined();
  });

  it('throws on a status it does not know instead of guessing (a new applier status needs a decision here)', () => {
    expect(() => carryAckOutcomeOf('brand-new')).toThrow(/brand-new.*carryAckOutcome/s);
  });
});
