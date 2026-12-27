# Distribute protocol 1.0.0 (SDK <-> local daemon)

Contract: `packages/machine-distribute-client/contract/distribute-protocol-1.json` (schemas, codes, phases), pinned to the code by `distributeProtocol.test.ts`. Design: `.claude/specs/2026-12-25_ordered-log/awaited-call.md`.

## Transport

Daemon-kit loopback HTTP, `POST /<command>`, bearer token from `<configDir>/health_token`. No new listener. Both commands need `"protocol": "<SemVer>"`; absent or not SemVer is refused.

## Commands

| Command | Request | Answer |
|---|---|---|
| `distributeSubmit` | `{ protocol, text, stdin? }` | `{ ok: true, id, daemon: { protocol, accepts, watchHoldMs }, notChecked? }` |
| `distributeWatch` | `{ protocol, id, revision }` | `{ ok: true, protocol, id, revision, phase, final, complete, index?, reason?, machines[], error? }` |
| any, refused | | `{ ok: false, code, message, fix }` |

- `submit` runs the same pre-check as `machine distribute` and returns once the awake set is frozen (first probe, up to `log.probeTimeoutMs`).
- `watch` is a held request: it answers when the state moves past `revision`, when the call is final, or after `log.watchHoldSeconds` (default 25) with the state unchanged. State, not events: ask again with the `revision` of the last answer; ask with 0 first. Stop at `final: true`.
- `notChecked`: machines that sent no allow list yet, the command may be refused there.

## Phases

| `phase` | Meaning | `final` |
|---|---|---|
| `deciding` | no decision yet (`reason` says why) | false |
| `applying` | decided at `index`, awake machines still apply | false |
| `final` | every awake machine is applied, refused, failed or unreachable | true |
| `not-decided` | ceiling reached before a decision: outcome UNKNOWN | true |
| `failed` | `log.maxAttempts` rounds without a decision | true |

`not-decided` and `failed` are data (`ok: true`) with `error: { code, message, fix }`. Neither means "not applied": read `machine distribute result <id>` before resubmitting.

## Errors (`ok: false`)

| Code | Fix named in the answer |
|---|---|
| `protocol-missing`, `protocol-invalid` | send `"protocol"` |
| `sdk-too-old` | update `@wadeck-app/machine-distribute-client` |
| `daemon-too-old` | `machine cli update`, restart the daemon |
| `starting` | ask again in a moment |
| `invalid-request`, `invalid-command`, `command-too-large` | numbers and the reference-by-id advice |
| `not-allowed` | per machine cause and the `machine admin allow ...` command; nothing submitted |
| `precheck-failed` | fix the file named |
| `submit-failed` | `machine status`, retry |
| `unknown-await` | `machine distribute result <id>` |
| `too-many-watchers` | `log.awaitMaxWatchers` |

## Timeouts

- The daemon HTTP server sets no response timeout: a held request is not cut (tested over the real server).
- The kit client default is 5 s and a client timeout is reported as "daemon not running". The client MUST pass `{ timeoutMs }` above `daemon.watchHoldMs` to `send()`; `assertClientTimeoutFits` (`distributeProtocol.ts`) throws with the fix.

## Compatibility

MINOR/PATCH add optional fields and codes: ignore unknown fields, treat an unknown `code` as opaque and an unknown machine `state` as failed-like, never as applied. MAJOR changes are announced in `accepts`; the daemon keeps the previous MAJOR for one release cycle.
