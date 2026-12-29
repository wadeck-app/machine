# Wrapper contract

**Status:** v6 2026-12-25, matches what is built (D-LOG-12). Details, guarantees and gaps: `tool-applier-contract.md`; internals of the log: `ordered-log.md`.

Architecture (user, binding): `machine` provides a network that passes commands IN ORDER; tools (flow, task, project, queue) build on it so their local state becomes ONE replicated state: worker registry, claims, task status and ids change only through commands. A command is executed only after it is accepted, then on EVERY node, in the same order. There is NO unordered send-to-all. Tool internals (flow, task, queue) are UNVERIFIED: no other repo was read.

## 1. What a tool does

- Submit: `machine distribute [--stdin] -- <command words>`. The command is an alias command (`<@alias> ...`, a plain command also works); `--stdin` is the UTF-8 body. The id printed is stable; `machine distribute result <id>` reads the outcome per node.
- Each node expands the alias with ITS OWN signed alias table (own program path per OS) and runs the line through ITS OWN allow list for the proposer, the same check as `machine run`. A message never creates a handler (hard rule 3); the allow list is the only authority.
- The tool is its own CLI: no applier is registered, no typed-args handler, no `position()`. `machine` never interprets the tool state.
- The wrapper plugin of a tool supplies only the alias definitions (one text per OS) and the allow requests (manifest, `<tool> remote manifest | machine admin allow-set-all --manifest -`), installed through the existing admin commands.

## 2. Result of a run on a node

| Exit | Recorded |
|---|---|
| 0 | done (first stderr line kept as `note`) |
| 10 | done, `refused by the tool: <reason>` (the tool's own deterministic rule, same on every node) |
| 75 | failed, `unsupported`: update the tool on this machine |
| other, timeout, not allowed here, unknown alias | failed (cause + fix) |

Context comes as environment variables `MACHINE_LOG_INDEX`, `MACHINE_LOG_PROPOSAL_ID`, `MACHINE_LOG_AT`, `MACHINE_LOG_ORIGIN`, `MACHINE_LOG_PROPOSER`, `MACHINE_LOG_SELF`, `MACHINE_LOG_CATCHUP`; stdin is the replicated body. A failed run is not retried and moves the cursor (`tool-applier-contract.md` sections 2, 3 and 11).

## 3. Resume after a restart

One global cursor, kept by `machine`. A crash between the end of the tool and the saved cursor re-runs the command when `cmdIdempotent` is true (default), so the tool dedupes on `MACHINE_LOG_PROPOSAL_ID`; when false it is recorded `failed: outcome unknown after a crash`.

## 4. Numbers and ids (decided D-LOG-5, reversible)

- Sequence numbers (for example `KEY-n`) are assigned by the tool from its own state in command order: `n = counter + 1`. A proposer never picks a number (two would collide).
- Task and comment ids are derived from `MACHINE_LOG_PROPOSAL_ID` (hash of it and a fixed label), never random. A duplicate id is the tool's to refuse, deterministically (exit 10 is the natural code).

## 5. Time (decided D-LOG-5, reversible)

The proposer sets `at` (`MACHINE_LOG_AT`). Every accepting node checks at first accept that `|at - its clock| <= log.skewBoundSeconds` (default 120 s, `distributed-mode.md` "Clocks" [V]) and that `at` is not below the previous command's `at`. It is NOT a certified wall clock: a lease or timeout that relies on it keeps a tolerance of the skew bound.

## 6. Size and attachments

A command is at most `log.maxCommandBytes` (default 139264) and a log message payload at most 256 KiB before sealing (`appMessage.ts`). Larger content travels BY REFERENCE (id and hash in the command): UNDESIGNED, open point O-5 in `ordered-log.md`. A tool whose commands may exceed the limit (flow `dispatch.claim` carries its request) must fit it or wait for O-5.

## 7. Worked examples (alias commands, one path)

Same path for all: `machine distribute -- <@alias> ...`, accepted, run on every node, `result <id>`. UNVERIFIED for flow, task and queue internals.

| Command | Effect on every node | Outside the replicated state |
|---|---|---|
| `<@task> new` | new task, number from the counter, id from the proposal id | none |
| `<@task> claim` | first claim per task wins by command order; later ones exit 10 | the claimant reacts to its own claim |
| `<@queue> push <event>` | the event enters the replicated queue state | local subscribers fire per node, idempotent on the proposal id |
| `<@flow> worker.register` / `worker.unregister` | the registry changes | none |
| `<@flow> dispatch.claim` | first claim per `requestId` wins | the winner (compare `MACHINE_LOG_SELF` with a `target` value in the text) starts the run |

Command longer than the 60 s peer limit (MACH-267): the target starts the work outside the apply and `result <id>` is read later. Update then restart as one unit (MACH-268): one alias whose expansion does both steps, or two commands in sequence.

## 8. What `machine` keeps outside the tool contract

| Transport | Use | Guarantee |
|---|---|---|
| direct `machine send` (built, `cliAppMessage.ts:176` [V]) | inside `machine` (carrying commands before acceptance) and 1-1 admin needs | one recipient, outbox until the addressee's signed ack; no sequence, no replication |
| `machine remote` / `machine run` | 1-1 live on a peer | no sequence, no store-and-forward, fails when the peer is off, 60 s and 1 MiB (`distributed-mode.md:26` [V]) |
| ssh | outside `machine` | no machine authentication, no rights manifest |

A tool does NOT loop over peers with `send`, `run` or ssh to replicate anything; replication is `machine distribute` only. `work-cluster-goal.md:9` ("switching transport is a configuration choice", `C:/Workspace_Tooling/_coordinator/.claude/docs/`) [V] is false for replicated state.

Store-and-forward before acceptance uses CARRIERS only, and only piece 1 is in scope now (`ordered-log.md` section 15): kind `app-message` in `CarryStore`, checked by the ORIGIN machine key instead of the admin check (`checkCarriedDocument`, `carry.ts:93` [V]; origin-key variant not built). The relay inbox leg is out of scope. Honest limit: a carrier is an online third machine; with every other machine off the command waits in the sender's outbox.
