// Ballot of a Paxos round (ordered-log.md section 5): (counter, proposerId), compared lexicographically. Pure.

export interface Ballot {
  readonly counter: number;
  readonly proposer: string;
}

export function compareBallots(a: Ballot, b: Ballot): number {
  if (a.counter !== b.counter) {
    return a.counter < b.counter ? -1 : 1;
  }
  if (a.proposer === b.proposer) {
    return 0;
  }
  return a.proposer < b.proposer ? -1 : 1;
}

export function parseBallot(x: unknown): Ballot {
  if (typeof x !== 'object' || x === null) {
    throw new Error('ballot: expected { counter, proposer }');
  }
  const b = x as Record<string, unknown>;
  if (typeof b.counter !== 'number' || !Number.isSafeInteger(b.counter) || b.counter < 0) {
    throw new Error('ballot: counter must be a non-negative whole number');
  }
  if (typeof b.proposer !== 'string' || b.proposer.length === 0) {
    throw new Error('ballot: proposer must be a non-empty machine id');
  }
  return { counter: b.counter, proposer: b.proposer };
}

/**
 * Randomized wait before a proposer retries after a nack (the only liveness mitigation built; the proposer hint is NOT built).
 * Both bounds are settings (`log.backoffMinMs`, `log.backoffMaxMs`) and the random source is injected: no constant here.
 */
export function randomizedBackoffMs(settings: { minMs: number; maxMs: number }, random: () => number): number {
  const { minMs, maxMs } = settings;
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || minMs < 0 || maxMs < minMs) {
    throw new Error(`backoff: need 0 <= log.backoffMinMs <= log.backoffMaxMs, got ${minMs} and ${maxMs}: fix the settings`);
  }
  const r = random();
  if (!(r >= 0 && r < 1)) {
    throw new Error(`backoff: the injected random must return a number in [0, 1), got ${r}`);
  }
  return Math.min(maxMs, Math.floor(minMs + r * (maxMs - minMs + 1)));
}
