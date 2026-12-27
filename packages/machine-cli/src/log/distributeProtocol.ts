// The local protocol between an SDK and the daemon for the awaited call (awaited-call.md sections 3 and 5, docs/distribute-protocol.md). SemVer, independent of the
// package versions. The same values are pinned to packages/machine-distribute-client/contract/distribute-protocol-1.json by distributeProtocol.test.ts.

export const DISTRIBUTE_PROTOCOL = '1.0.0';
/** The protocol range this daemon serves: the previous MAJOR is added here when a 2.x exists. */
export const DISTRIBUTE_ACCEPTS = '>=1.0.0 <2.0.0';
const SERVED_MAJOR = 1;

/** Every `code` of a refused request (`ok: false`). */
export const DISTRIBUTE_ERROR_CODES = ['protocol-missing', 'protocol-invalid', 'sdk-too-old', 'daemon-too-old', 'starting', 'invalid-request', 'invalid-command', 'command-too-large', 'not-allowed', 'precheck-failed', 'submit-failed', 'unknown-await', 'too-many-watchers'] as const;
export type DistributeErrorCode = (typeof DISTRIBUTE_ERROR_CODES)[number];

/** The `phase` of a watch answer. */
export const DISTRIBUTE_PHASES = ['deciding', 'applying', 'final', 'not-decided', 'failed'] as const;
export type DistributePhase = (typeof DISTRIBUTE_PHASES)[number];

/** `error.code` of a final answer whose command will not be applied by this call (data, not a refusal). */
export const DISTRIBUTE_FINAL_ERROR_CODES = ['not-decided', 'not-decided-after-attempts'] as const;

export type ProtocolCheck = { ok: true } | { ok: false; code: DistributeErrorCode; message: string; fix: string };

/** The `protocol` field of every request: absent or not SemVer is refused (no legacy), a MAJOR this daemon does not serve is refused on the side that must update. */
export function checkProtocol(given: unknown): ProtocolCheck {
  if (given === undefined) {
    return { ok: false, code: 'protocol-missing', message: `the request has no "protocol" field: this daemon speaks distribute protocol ${DISTRIBUTE_PROTOCOL} and accepts no request without it`, fix: `add "protocol": "${DISTRIBUTE_PROTOCOL}" to the request (the SDK does it; update @wadeck-app/machine-distribute-client if it does not)` };
  }
  const m = typeof given === 'string' ? /^(\d+)\.(\d+)\.(\d+)$/.exec(given) : null;
  if (m === null) {
    return { ok: false, code: 'protocol-invalid', message: `"protocol" must be a SemVer string like "${DISTRIBUTE_PROTOCOL}", got ${JSON.stringify(given)}`, fix: `send "protocol": "${DISTRIBUTE_PROTOCOL}"` };
  }
  const major = Number(m[1]);
  if (major < SERVED_MAJOR) {
    return { ok: false, code: 'sdk-too-old', message: `the client speaks distribute protocol ${String(given)}, this daemon serves ${DISTRIBUTE_ACCEPTS}`, fix: 'update @wadeck-app/machine-distribute-client, then run the call again' };
  }
  if (major > SERVED_MAJOR) {
    return { ok: false, code: 'daemon-too-old', message: `the client speaks distribute protocol ${String(given)}, this daemon serves ${DISTRIBUTE_ACCEPTS}`, fix: 'run `machine cli update`, then restart the daemon (`orch restart-job machine`)' };
  }
  return { ok: true };
}

/**
 * A held request is silent for up to `holdMs`: the client request timeout must be longer, or the client gives up before the daemon answers (the daemon-kit client maps a
 * timeout to "daemon not running" and its default is 5 s). Throws with the fix.
 */
export function assertClientTimeoutFits(timeoutMs: number, holdMs: number): void {
  if (!(timeoutMs > holdMs)) {
    throw new Error(`the client request timeout (${timeoutMs} ms) is not longer than the daemon hold (${holdMs} ms, log.watchHoldSeconds): the client would give up before the daemon answers. Pass { timeoutMs } above ${holdMs} to send(), or lower log.watchHoldSeconds in log-settings.json`);
  }
}
