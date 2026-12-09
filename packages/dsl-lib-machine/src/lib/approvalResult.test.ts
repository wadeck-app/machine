import { describe, expect, it } from 'vitest';
import { dedupeReport, isDeliveryMachine, type DeliveryMachine } from './approvalResult.js';

// The structure the daemon answers for a delivery, and the raw CLI text (shown behind "Details", without the lines it repeats). What the page SAYS about it is
// lib/deliveryOutcome.ts.

const machine = (over: Partial<DeliveryMachine> = {}): DeliveryMachine => ({ uuid: 'u', name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do', ...over });

describe('isDeliveryMachine', () => {
  it('accepts the shape the daemon answers', () => {
    expect(isDeliveryMachine(machine())).toBe(true);
  });

  it('accepts the optional cause of a refusal (a printable string), and refuses a cause that is not text', () => {
    expect(isDeliveryMachine(machine({ cause: 'the registration expired' }))).toBe(true);
    expect(isDeliveryMachine({ ...machine(), cause: 42 })).toBe(false);
  });

  it('accepts the offline state (signed and recorded here, not delivered yet)', () => {
    expect(isDeliveryMachine(machine({ state: 'offline', code: 'unreachable' }))).toBe(true);
  });

  it('refuses any other shape instead of showing a half-known state', () => {
    expect(isDeliveryMachine({ ...machine(), state: 'waiting' })).toBe(false);
    expect(isDeliveryMachine(null)).toBe(false);
    expect(isDeliveryMachine({ ...machine(), next: undefined })).toBe(false);
  });
});

describe('dedupeReport', () => {
  it('keeps the order and drops a line that was already said (the boilerplate of each machine, a repeated warning)', () => {
    const text = ['[ok] a', '[info] sealed', '[warn] retry', '[info] sealed', '', '[warn] retry', '[error] b'].join('\n');
    expect(dedupeReport(text)).toBe(['[ok] a', '[info] sealed', '[warn] retry', '[error] b'].join('\n'));
  });

  it('an empty report stays empty', () => {
    expect(dedupeReport('')).toBe('');
  });
});
