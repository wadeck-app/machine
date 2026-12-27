import type { AppMessageSendResult } from '../appMessageSend.js';
import { check, type Report, type SimNet, type SimNode } from './simNet.js';

// The shape of a scenario. To add one: export a `Scenario` from a new file and list it in `scenario.ts`. A scenario drives the harness, states what MUST hold
// with `check` (throws, the run fails), and returns what the table needs.

export interface ScenarioOutcome {
  /** What the numbers are "per": wake-ups, flush rounds, ... (frames per event = frames / events). At least 1. */
  events: number;
  /** Delivery latency after the event that made delivery possible (wake, heal): simulated and real milliseconds. */
  latency?: { simMs: number; realMs: number };
  /** One line each, for the table: what was observed that a number does not say. */
  notes?: string[];
  /** A defect of the code under test that the scenario OBSERVED (id, cause, fix). Printed and written to the results: never hidden in a note. */
  findings?: string[];
}

export interface Scenario {
  id: string;
  title: string;
  /** 3 to 8 (default 3). */
  size?: number;
  /** Real ms a sender waits for an answer (default 300). */
  answerTimeoutMs?: number;
  run(net: SimNet): Promise<ScenarioOutcome>;
}

export interface ScenarioResult {
  id: string;
  title: string;
  seed: number;
  ok: boolean;
  /** Set when `ok` is false: the failed expectation or the error, with its cause. */
  error?: string;
  report: Report;
  events: number;
  framesPerEvent: number;
  latency?: { simMs: number; realMs: number };
  notes: string[];
  findings: string[];
}

export const payload = (text = '{"t":1}'): Uint8Array => new TextEncoder().encode(text);

/**
 * `machine outbox flush` called every `stepSec` simulated seconds until something is sent (the best case of a periodic flush; today nothing calls it by
 * itself). Returns what the first non-empty flush did and the simulated seconds waited. Fails loudly after `capSec`.
 */
export async function flushWhenDue(net: SimNet, node: SimNode, stepSec = 1, capSec = 2 * 3600 + 60): Promise<{ results: AppMessageSendResult[]; waitedSec: number }> {
  for (let waited = 0; waited <= capSec; waited += stepSec) {
    const results = await node.flush();
    if (results.length > 0) {
      return { results, waitedSec: waited };
    }
    net.advance(stepSec);
  }
  throw new Error(`${node.name}: no message became due within ${capSec} simulated seconds (the outbox holds ${node.outbox.list().length})`);
}

/** Like `flushWhenDue`, repeated until a result is `acked` (other results are retries that failed again). `attempts` = flush rounds that sent something. */
export async function flushUntilAcked(net: SimNet, node: SimNode, stepSec = 1, capSec = 24 * 3600): Promise<{ result: AppMessageSendResult; waitedSec: number; attempts: number }> {
  let waitedSec = 0;
  for (let attempts = 1; waitedSec <= capSec; attempts++) {
    const r = await flushWhenDue(net, node, stepSec, capSec);
    waitedSec += r.waitedSec;
    const acked = r.results.find((x) => x.state === 'acked');
    if (acked !== undefined) {
      return { result: acked, waitedSec, attempts };
    }
    net.advance(stepSec);
    waitedSec += stepSec;
  }
  throw new Error(`${node.name}: nothing was acknowledged within ${capSec} simulated seconds (the outbox holds ${node.outbox.list().length})`);
}

export function checkAcked(r: AppMessageSendResult, status: 'handled' | 'duplicate', what: string): void {
  check(r.state === 'acked' && r.status === status, `${what}: expected acked/${status}, got ${r.state === 'acked' ? `acked/${r.status}` : `waiting/${r.reason}`}`);
}

export function checkWaiting(r: AppMessageSendResult, reason: string, what: string): void {
  check(r.state === 'waiting' && r.reason === reason, `${what}: expected waiting/${reason}, got ${r.state === 'acked' ? `acked/${r.status}` : `waiting/${r.reason}: ${r.message}`}`);
}
