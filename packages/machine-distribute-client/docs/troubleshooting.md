# Troubleshooting

Every rejection carries `message` (cause) and `fix`. When `id` is set the command was submitted: read `await result(id)` before anything else.

| `code` | Cause | What to do |
|---|---|---|
| `daemon-not-running` | No daemon for this `configDir`, or the connection broke on submit | `machine startup enable` or `orch restart-job machine`; check the `configDir` option if you use another config dir |
| `daemon-too-old` | The daemon does not know `distributeSubmit` (or `actorStatus`, with `actor`; `blobStatus`, with `attachments`), or speaks an older protocol | `machine cli update`, then restart the daemon. Nothing was submitted |
| `sdk-too-old` | The daemon does not accept this SDK's protocol | Update `@wadeck-app/machine-distribute-client` |
| `not-allowed` | The pre-check refused: a machine's allow list does not permit the command | Run the `machine admin allow ...` command named in `fix`. Nothing was submitted |
| `attachments-need-actor` | `attachments` without `actor` | Add `actor` |
| `attachment-invalid` | A file is missing, not regular, unreadable, over 10 MiB, over 10 files, or its name is refused | Fix the file named in `message` |
| `attachments-too-large`, `attachment-store-full` | Over `attachmentStoreMaxBytes`, or queued messages fill the store | Follow `fix`: raise the setting or `machine distribute skip` |
| `attachments-unsupported` | A machine named in `message` never said it supports attachments: older release, or not heard from since its update | `machine cli update` on it; if it sleeps, `machine wake <machine>`; send again. Never updatable: `machine admin revoke <machine>`, or `leftAside` in the sender's `log-settings.json`. Nothing was submitted |
| `precheck-failed` | A file of the pre-check is unreadable | Fix the file named in `message` |
| `command-too-large`, `invalid-command` | Over the size limit, or not printable ASCII | Put the data in `stdin`, or send a reference (an id) |
| `invalid-request` | A field of the request is wrong (for example `stdin` is not text) | Fix the call |
| `starting` | The daemon log is still starting | Ask again in a moment |
| `submit-failed` | The daemon did not accept the command | `machine status`, then run the call again |
| `not-decided` | No decision before the ceiling, or no quorum after every attempt. The outcome is unknown | Read `result(id)` later; do not resubmit blindly |
| `aborted` | Your `AbortSignal` fired | The command is not cancelled; read `result(id)` |
| `daemon-lost` | The daemon stayed away longer than `reconnectGraceMs` | Start the daemon, then read `result(id)` |
| `unknown-await` | This daemon has no call with that id (other machine, too old, or never started) | `machine distribute result <id>` on the machine that submitted |
| `too-many-watchers` | More held requests than `log.awaitMaxWatchers` | Close the watchers you do not need, or raise the setting |
| `daemon-auth` | The token of `configDir` is refused: another daemon answers on that port | Check the `configDir` option and `machine status` |
| `daemon-error`, `bad-answer` | The daemon failed or answered something that is not the protocol | `machine cli update`, restart the daemon; report the full message if it persists |

## A machine shows `unreachable`

It was awake at submission and did not report in time. It may have applied the command: its late outcome is stored and appears in `result(id)`. Usual causes: the machine went to sleep, or runs an older build without outcome reports (update every machine together).

## A call hangs

It waits for every awake machine, up to the daemon ceiling (`log.awaitCeilingSeconds`, 600 by default). Pass `onProgress` to see which machines are awaited, and `signal` to stop waiting (the command keeps going).
