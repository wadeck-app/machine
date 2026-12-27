import { SimNet, type Report } from './simNet.js';
import { directScenarios } from './scenariosDirect.js';
import type { Scenario, ScenarioResult } from './scenarioTypes.js';

export type { Scenario, ScenarioResult } from './scenarioTypes.js';

// The registry. To add scenarios (automatic outbox flush by the daemon, daemon wake, carried rights document, ...): write a file that exports `Scenario[]`
// (see scenariosDirect.ts) and spread it here. Ids are unique; a duplicate stops the run.
export const scenarios: Scenario[] = [...directScenarios];

const ids = scenarios.map((s) => s.id);
const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
if (duplicate !== undefined) {
  throw new Error(`two simulation scenarios have the id "${duplicate}": ids must be unique (see src/sim/scenario.ts)`);
}

const EMPTY: Report = { messages: 0, acked: 0, waiting: 0, expired: 0, lost: 0, handlerRuns: 0, duplicates: 0, connectAttempts: 0, connectRefused: 0, framesOut: 0, framesIn: 0, requestsDropped: 0, answersDropped: 0, framesPerMessage: 0 };

/** Runs one scenario on a fresh network. A failed expectation or an error is a result with `ok: false` and its cause, never swallowed. */
export async function runScenario(scenario: Scenario, seed: number): Promise<ScenarioResult> {
  const net = await SimNet.create({ seed, size: scenario.size ?? 3, ...(scenario.answerTimeoutMs !== undefined ? { answerTimeoutMs: scenario.answerTimeoutMs } : {}) });
  try {
    let outcome;
    try {
      outcome = await scenario.run(net);
    } catch (e) {
      return { id: scenario.id, title: scenario.title, seed, ok: false, error: (e as Error).stack ?? String(e), report: { ...EMPTY, ...net.report() }, events: 0, framesPerEvent: 0, notes: [], findings: [] };
    }
    const report = net.report();
    const events = Math.max(1, outcome.events);
    return {
      id: scenario.id,
      title: scenario.title,
      seed,
      ok: true,
      report,
      events,
      framesPerEvent: Math.round(((report.framesOut + report.framesIn) / events) * 100) / 100,
      ...(outcome.latency !== undefined ? { latency: outcome.latency } : {}),
      notes: outcome.notes ?? [],
      findings: outcome.findings ?? [],
    };
  } finally {
    await net.close();
  }
}
