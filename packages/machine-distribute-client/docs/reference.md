# Reference

## Options shared by `distribute`, `result` and `actorQueues`

Plain functions: nothing is kept between calls, so each call takes these options (all optional).

| Option | Default | Meaning |
|---|---|---|
| `configDir` | `MACHINE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/machine`, else `~/.config/machine` | Where the daemon writes its port file and `health_token` |
| `reconnectGraceMs` | `30000` | How long the daemon may be away during a call before `DaemonLostError` |
| `reconnectPauseMs` | `1000` | Pause between two attempts to reach a daemon that is away |

There is no option for the wait itself: the daemon holds each request, with no timeout on either side, and answers when the state changes.

## `distribute(command, options?)`

`options` = the shared options above + the table below. `result(id, options?)` takes the shared options only.

`command` is the alias command text (`<@queue> push build.done`): 1 to 2048 printable ASCII characters. Put data in `stdin` (UTF-8 text), or send a reference (an id) in the text.

| Option | Meaning |
|---|---|
| `stdin` | Body of the command |
| `actor` | Sends the command as a message to this actor; see Actor messages |
| `attachments` | `[{ path, name? }]`, with `actor` only; see Attachments |
| `signal` | `AbortSignal`; see Abort |
| `onProgress` | `({ phase, awaiting, reason? })`, called at each change reported by the daemon; no effect on the result. An exception thrown by it rejects the call |
| `onSubmitted` | `(id, warnings?)` (`warnings`: actor messages a target does not allow yet, also `result.warnings`), called once right after the daemon accepted the command and before the call waits: print it so an interrupted or undecided call can be read later with `result(id)` |

Resolves with:

| Field | Meaning |
|---|---|
| `id` | The call; give it to `result(id, options?)` |
| `index` | Log slot, once decided |
| `complete` | No machine is still awaited |
| `machines[]` | One per enrolled machine, origin included, sorted by name |

Per machine:

| `state` | Meaning |
|---|---|
| `applied` | Exit 0 |
| `refused` | The machine's tool refused (exit 10); `reason` is its first stderr line, at most 200 characters |
| `failed` | Failed, timed out, not allowed there, unknown alias; see `code`, `exit`; `divergent` is set |
| `pending-delivered-on-wake` | Asleep at submission; applies the command when it wakes; not awaited |
| `unreachable` | Awake at submission, decided, no outcome (`no-answer`, `no-outcome-in-time`). Unknown whether it applied; a late outcome appears in `result(id, options?)` |
| `awaiting` | Only in `result(id, options?)` of a call in progress |

`self` is `true` on the entry of the calling machine, `false` on the others, absent when the daemon is too old to say.

`code` is an opaque string (new values may appear); an unknown `state` of a newer daemon is reported as `failed`, never as `applied`. `divergent` marks a machine that failed this or an earlier command (`divergentSince` is the log index). The result is what each machine reports, not a proof.

## Actor messages

`actor` queues the command for that actor on each machine. The returned `id` is the `id` of the delivery line. The SDK first asks the daemon for its queues: without actor support it rejects `DaemonTooOldError` and submits nothing.

| `state` | Meaning |
|---|---|
| `applied` / `refused` / `ignored` | The actor's answer (`ignored` also: skipped by the operator); `refused` and `ignored` carry `reason` |
| `blocked` | The queue is stopped on message `blockedOn` (this call's `id`, or one ahead of it) |
| `unavailable` | The actor is not available for `blockedOn`; redelivered on the next event |

`blocked` and `unavailable` are not final: `distribute` keeps waiting, up to the daemon ceiling (600 s), then resolves with `complete: false`. Pass `signal` to stop earlier. A queued message keeps that state after the head is released, until its own outcome.

`reason` reaches you with these changes only: non-ASCII and control characters become `?`; cut with `...` at 500 characters, then at the daemon's `log.awaitMaxReasonChars` (default 200); `blocked`/`unavailable` reasons start with `actor "<name>" is ...`, inside that bound.

`actorQueues(options?)` returns `ActorQueueStatus[]` for THIS machine only:

| Field | Meaning |
|---|---|
| `actor`, `running` | Name; whether its process runs |
| `queued` | Messages in the queue, head included |
| `head?` | `{ id, attempts }` |
| `phase?` | `queued`, `delivering`, `unavailable`, `blocked` |
| `block?`, `unavailableReason?` | `{ code, reason }` / text, up to 500 characters, not reduced to ASCII |
| `error?` | The queue file is unusable |

## Attachments

`path` is resolved against the caller's cwd; `name` defaults to the basename. At most 10 regular files of 10 MiB each. The daemon copies them before `onSubmitted`, so the sources may be deleted from then on. A daemon below protocol 1.1.0 rejects with `DaemonTooOldError` and nothing is submitted; a refused file rejects with `AttachmentError`. So does a target machine not yet known to support attachments (`attachments-unsupported`, see [troubleshooting](troubleshooting.md)); a sleeping machine that once said it does passes. What the actor receives: [tool integration rules](https://github.com/wadeck-app/machine/blob/main/docs/tool-integration-rules.md#actors).

## `result(id, options?)`

One request, no wait. Rejects `NotDecidedError` for a call that was never decided, `DistributeRefusedError` (`unknown-await`) for an id this daemon does not know.

## Abort

Aborting rejects `AbortedError` at once. The command is not cancelled: nothing can be revoked from the log, so it may still be decided and applied; read `result(id, options?)`. Aborted before the command is sent: nothing was submitted. Aborted while the daemon takes the command: it may have been submitted and the SDK has no id. The held request is released (`distributeRelease`), so an aborted call does not keep the process alive. When the daemon cannot release it (a daemon older than the SDK), a Node warning says so.

## Reconnect

The daemon keeps each call (restart included), so the SDK re-asks `distributeWatch(id, revision)` after a lost connection, with a pause of `reconnectPauseMs`, until `reconnectGraceMs` has passed without an answer: then `DaemonLostError` with the id. `starting` answers count as away.

## Versioning

The SDK sends its protocol (`PROTOCOL`, SemVer, independent of the package version) in every request. At submit it checks the daemon's `protocol` and `accepts`: a daemon below the SDK major gives `DaemonTooOldError`, a daemon that does not accept the SDK gives `SdkTooOldError`. MINOR/PATCH changes add optional fields and codes, which are ignored or kept opaque. Details: `docs/distribute-protocol.md`.

## Errors

All extend `MachineDistributeError { code, message, fix, id? }`.

| Class | `code` | Submitted? |
|---|---|---|
| `DaemonNotRunningError` | `daemon-not-running` | no |
| `DaemonTooOldError` | `daemon-too-old` | no |
| `SdkTooOldError` | `sdk-too-old` | no |
| `NotAllowedError` | `not-allowed` | no |
| `AttachmentError` | `attachments-need-actor`, `attachment-invalid`, `attachments-too-large`, `attachment-store-full`, `attachments-unsupported` | no |
| `CommandTooLargeError`, `InvalidCommandError` | `command-too-large`, `invalid-command` | no |
| `StartingError` | `starting` | no (on submit) |
| `NotDecidedError` | `not-decided` | yes: outcome unknown |
| `AbortedError` | `aborted` | maybe, see Abort |
| `DaemonLostError` | `daemon-lost` | yes |
| `DistributeRefusedError` | the daemon's code (`precheck-failed`, `submit-failed`, `unknown-await`, `too-many-watchers`, `invalid-request`, `daemon-auth`, `daemon-error`, ...) | see `id` |
| `BadAnswerError` | `bad-answer` | see `id` |

Fixes per error: [troubleshooting](troubleshooting.md).
