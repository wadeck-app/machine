// The time limit the peer puts on a command it runs (MACH-244). Pure, no I/O: the page (browser bundle) and the CLI print it.
// Long commands are out of scope for machine (user decision 2026-12-24): machine starts things, it does not wait for them.

/**
 * The seconds after which the peer stops a command. The peer applies it in peerService.ts as DEFAULT_TIMEOUT_MS (60_000); the test of
 * peerRunLimit.contract.test.ts in machine-cli fails when the two differ.
 */
export const PEER_RUN_LIMIT_SECONDS = 60;

/** The way out of a command that needs longer than the limit, in one sentence. */
export const PEER_RUN_WAY_OUT = 'start a long job with a short command that triggers an event, a task or a flow (machine only starts things, it does not wait for them)';

/** The stop at the time limit: the value, the machine when known, what is kept or lost, the way out. */
export function runStoppedByLimitText(machine?: string): string {
  return `the command was stopped on ${machine ?? 'the peer'}: it exceeded the time limit of the peer (${PEER_RUN_LIMIT_SECONDS} s) and was killed; the output printed before the stop is kept, the rest of the work is lost. To run longer: ${PEER_RUN_WAY_OUT}`;
}
