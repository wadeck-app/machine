import { describe, expect, it } from 'vitest';
import { runScenario, scenarios } from './scenario.js';

// Every scenario states its own expectations with `check` (they throw loudly); this runs them all with the default seed and adds the invariants that must hold
// for EVERY scenario of the direct path: nothing lost, nothing handled twice.

const SEED = 1;

describe('simulation scenarios (direct app-messages, steps 6-7)', () => {
  it('has the scenarios of the brief', () => {
    expect(scenarios.map((s) => s.id)).toEqual(
      expect.arrayContaining(['off-node-wake', 'backoff-wake-latency', 'lost-ack', 'dropped-request', 'expiry', 'restart-in-doubt', 'forged-ack', 'replayed-envelope', 'clock-skew', 'slow-link-partition', 'lossy-mesh']),
    );
  });

  it.each(scenarios.map((s) => [s.id, s] as const))('%s: its expectations hold, nothing lost, no handler run twice', async (_id, scenario) => {
    const result = await runScenario(scenario, SEED);
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.report.lost).toBe(0);
    expect(result.report.duplicates).toBe(0);
  });

  it('is deterministic: the same seed gives the same counts (real milliseconds excluded)', async () => {
    const scenario = scenarios.find((s) => s.id === 'lossy-mesh');
    expect(scenario).toBeDefined();
    const a = await runScenario(scenario!, 3);
    const b = await runScenario(scenario!, 3);
    expect(a.ok && b.ok).toBe(true);
    expect(b.report).toEqual(a.report);
    expect(b.events).toBe(a.events);
  });
});
