# Distribute protocol 1.0.0 (SDK <-> local daemon)

Contract: `packages/machine-distribute-client/contract/distribute-protocol-1.json` (schemas, codes, phases), pinned to the code by `distributeProtocol.test.ts`. Design: `.claude/specs/2026-12-25_ordered-log/awaited-call.md`.

## Transport

Daemon-kit loopback HTTP, `POST /<command>`, bearer token from `<configDir>/health_token`. No new listener. All commands need `"protocol": "<SemVer>"`; absent or not SemVer is refused.

## Commands

| Command | Request | Answer |
|---|---|---|
| `distributeSubmit` | `{ protocol, text, stdin?, actor? }` | `{ ok: true, id, daemon: { protocol, accepts }, notChecked? }` |
| `distributeWatch` | `{ protocol, id, revision, watcher? }` | `{ ok: true, protocol, id, revision, phase, final, complete, index?, reason?, machines[], error? }` |
| `distributeRelease` | `{ protocol, watcher }` | `{ ok: true }` |
| any, refused | | `{ ok: false, code, message, fix }` |

- `submit` runs the same pre-check as `machine distribute` and returns once the awake set is frozen (first probe, up to `log.probeTimeoutMs`).
- `watch` is a held request: it answers when the state moves past `revision` or when the call is final, with no timer of its own. A call that nothing else changes ends at `log.awaitCeilingSeconds` (default 600, checked every `log.awaitProbeIntervalMs`). A stopping daemon answers with the state unchanged. State, not events: ask again with the `revision` of the last answer; ask with 0 first. Stop at `final: true`.
- `release` answers at once, state unchanged, the held `watch` of that `watcher` only (an id chosen by the caller, 1 to 64 characters). Sent when a caller gives up (SDK abort, end of the CLI wait). One that arrives before its `watch` answers that `watch` when it comes.
- `notChecked`: machines that sent no allow list yet, the command may be refused there.

## Actor messages

`actor` makes the command a message queued for that actor on each machine (`tool-integration-rules.md`, "Actors"). The SDK has no option for it yet. A daemon without actors may ignore the field and run the text as a command: `machine distribute --actor` asks `actorStatus` first, and any other client must do the same.

| Machine `state` | Meaning | Final |
|---|---|---|
| `blocked` | the actor queue is stopped on this message (`reason`); it resumes after the fix, `retry` or `skip` | no |
| `ignored` | the actor answered `ignored`, or the message was skipped | yes |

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

- The client sets NO timeout on `distributeWatch` (daemon-kit: `{ timeoutMs: 0 }`). Its default is 5 s and reports "daemon not running". A daemon that dies closes the socket.
- The daemon HTTP server cuts no held response: Node's `requestTimeout` and `headersTimeout` bound receiving the request, `keepAliveTimeout` the idle time after a response, `server.timeout` is 0.
- A caller that dies leaves its request held, and counted in `log.awaitMaxWatchers`, until the next change of the call or the ceiling. Accepted.

## Compatibility

MINOR/PATCH add optional fields and codes: ignore unknown fields, treat an unknown `code` as opaque and an unknown machine `state` as failed-like, never as applied. MAJOR changes are announced in `accepts`; the daemon keeps the previous MAJOR for one release cycle.
