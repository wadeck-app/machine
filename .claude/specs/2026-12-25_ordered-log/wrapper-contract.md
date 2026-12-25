# Wrapper contract

**Status:** DRAFT v3 2026-12-25. The one interface a tool wrapper uses; the transport is chosen by configuration. Verbs: `distributed-mode.md` lines 60-69 (section 3) [V]. How `distribute` agrees on a shared sequence is internal to `machine` (`ordered-log.md`); this file uses none of that vocabulary. Wrapper internals (task, flow) are UNVERIFIED: no other repo was read.

## 1. Interface (what a tool sees)

| Verb | Meaning |
|---|---|
| `send(alias command, targets?)` | alias NAME + typed args. `targets` = machine names or `all` (default for `distribute`); `send` and `remote` take exactly one machine. Returns an id at once, never the command's output |
| `receive()` | only the commands this machine must handle, in the sequence the transport delivers them |
| `ack(id)` | the tool says the command is handled on this machine |
| `status(id)` | per machine, one of the four states below |
| `handled?(id)` (OPTIONAL) | idempotency probe, answered by the tool: `handled`, `not handled`, `unknown`. Used by `machine` after a crash between start and done. A tool without it, or answering `unknown`, gets those commands held for a human decision unless it declares itself idempotent on the id |

Neutral states (the only ones a tool sees):

| State | Meaning |
|---|---|
| `pending(reason, machines)` | not finished yet. Reasons: `not enough machines reachable`, `machines out of sync`, `an admin document is missing on <machines>`, `waiting for a human decision`, `peer off`. A wait is never a failure |
| `done` | handled on that machine |
| `skipped(reason)` | deliberately not run there: `unknown command here`, `not allowed here`, `sender no longer trusted`, `expired` (the sender is told explicitly; nothing is dropped silently) |
| `failed(cause, fix)` | tried and failed, with the action to take |

Machine-level human commands (inspecting or resolving held commands) exist in the `machine` CLI but are not part of this contract.

## 2. Who runs what

- `distribute`: every machine receives every command and records it. The machines in `targets` EXECUTE it (default `all`: a tool's replicated state is updated by commands addressed to `all`). `receive()` returns only the commands addressed to this machine.
- `send` and `remote`/`run`: the one named machine executes.
- A machine runs a command only through its own allow check (hard rule 3); a command is never authority.
- While one command is held for a human decision on a machine, later commands on that machine wait behind it: a tool must expect stale local state until it is resolved.

## 3. Transports (chosen by configuration)

| Transport | Command | Use |
|---|---|---|
| distribute | `machine distribute` (new) | every machine, one shared sequence, stored and forwarded |
| send | `machine send` (built: `cliAppMessage.ts:176`) [V] | one recipient, outbox until the addressee's signed ack |
| remote / run | `machine remote`, `machine run` | live 1-1 on one peer |
| ssh | `ssh` | outside machine |

## 4. What each transport documents it guarantees

| Property | distribute | send | remote / run | ssh |
|---|---|---|---|---|
| Uniform delivery (every machine gets the same commands in one shared sequence) | yes | no | no (intended) | no |
| Store-and-forward | yes | yes | no: fails when the peer is off | no |
| Ack | signed, per machine | signed by the addressee | exit code | exit code |
| Dedupe | yes | by message id (`appMessageDedupe.ts`) [V] | none | none |
| Who authorises | receiver's admin-signed message-rights row, then the executor's allow check | same | the peer's admin-signed allow list | nothing from `machine`: no machine authentication, no rights manifest |
| Peer must be awake | no | no | yes | yes |
| Size | 16 KiB per command | 16 KiB payload (`appMessage.ts:17`) [V] | 60 s, 1 MiB output (`distributed-mode.md:26`) [V] | none from machine |

`machine` does not know the tool and does not check that a transport suits it. First usable version: `send` only (built); `distribute` is not built.

## 5. Store-and-forward leg: carriers only

- Uses CARRIERS only: new kind `app-message` in `CarryStore`, checked by the ORIGIN machine's key instead of the admin check (`checkCarriedDocument`, `carry.ts:93` [V]; the origin-key variant is not built).
- The relay inbox leg is OUT OF SCOPE: machine tokens cannot PUT there (decision 74 stays; not re-read, UNVERIFIED).
- Honest limit: a carrier is an online third machine. With every other machine off, the message waits in the sender's outbox.

## 6. Consumer examples (tool level only)

| Case | Tracking | Via the contract | Open |
|---|---|---|---|
| Command longer than the 60 s peer limit; result read later by id (`flow remote run --wait` is killed at 60 s today) | MACH-267 | `send` the alias command, keep the id, read `status(id)` later | UNVERIFIED: how flow runs it; the executing side must keep its outcome until read |
| Update then restart as one unit | MACH-268 | one alias command whose expansion does both steps, or two the tool sequences by `status(id)` | UNVERIFIED: whether both are allowed aliases; restart behaviour per OS |

## 7. Uniqueness and uniform delivery are the wrapper's requirement

"Switching transport is a configuration choice" (`work-cluster-goal.md:9`, `C:/Workspace_Tooling/_coordinator/.claude/docs/`) [V] is FALSE for semantics that need uniqueness (one claimant per task) or uniform delivery: only `distribute` gives them. A wrapper that needs them must say so in its own spec and REFUSE a transport that does not give them, at the wrapper's configuration time, by the wrapper itself (error naming the wrapper, the transport, the missing property and the setting to change). `machine` cannot do this check.

Lease, claim, heartbeat and result meaning are tool logic and live in the tool's spec (task wrapper, task-owner): the old lease of `distributed-mode.md:155` moves there.

## 8. Plug-ins (what the contract needs from them)

| Plug-in | Needs | Everything else |
|---|---|---|
| task wrapper (TaskWire port with adapters; queue-owner coordinates) | one adapter per transport implementing the verbs; refuses a transport without uniqueness (section 7); ideally answers `handled?` | UNVERIFIED |
| flow `remote` adapter | an adapter for `remote`/`run` and, for long runs, for `send` plus `status(id)` | UNVERIFIED |
