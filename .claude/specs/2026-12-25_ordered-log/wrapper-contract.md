# Wrapper contract

**Status:** DRAFT v5 2026-12-25 (D-LOG-7 applied). SUPERSEDED IN PART by D-LOG-12 (built, `tool-applier-contract.md`; `distribute submit|applier|note|tally` and `log-appliers.json` were removed 2026-12-25): `machine distribute [--stdin] -- <command>` replicates commands, resolved per node; the typed-args `submit` / handler model of sections 1 and 2 below is not what is built and is not yet rewritten. Architecture (user, binding): `machine` provides a distributed network that passes commands IN ORDER; tools (flow, task, project, queue) build on it so their local state becomes ONE replicated state with the same memory on every node: worker registry, claims, task status and ids change only through commands. A command is executed only after it is accepted, then on EVERY node, in the same order. There is NO unordered send-to-all: a registration is a command, not a broadcast. How `machine` agrees on the order is internal (`ordered-log.md`); this file uses none of that vocabulary. Verbs derive from `distributed-mode.md` lines 60-69 [V]. Tool internals (flow, task, queue) are UNVERIFIED: no other repo was read.

## 1. What a tool does

| Element | Contract |
|---|---|
| `submit(alias command + typed args)` | returns a command id at once. The id is stable; the tool may derive its own ids from it (section 4) |
| `result(id)` | `pending(reason)` until the command is accepted, then per node `done`, `skipped(reason)` or `failed(cause, fix)` |
| Apply handler | The tool REGISTERS one handler per topic, by code or configuration on each node (hard rule 3: a message never creates a handler; precedent: `AppMessageHandlers.register`, `appMessageHandlers.ts:21,24` [V]). `machine` calls it for every accepted command, in order, exactly once per node, never before acceptance |
| Replicated store | The tool keeps its replicated state in its OWN store; `machine` never interprets it |
| `position()` | returns an opaque token; section 3 |
| State of this node | `caught up` or `catching up (behind by n commands)`, so the tool can show a node that is behind |

Neutral states: `pending(reason, machines)` with reasons `not enough machines reachable`, `machines out of sync`, `an admin document is missing on <machines>`, `peer off` (a wait is never a failure); `done`; `skipped(reason)` with `unknown command here`, `not allowed here`, `sender no longer trusted`, `expired` (the sender is told, nothing is dropped silently), `duplicate id`; `failed(cause, fix)`.
## 2. The apply handler

- Input: `{ proposalId, origin machine, self, targets, at, alias, args }`. The tool can tell "I am the origin" and "I am a target" by comparing `self`.
- It is a pure function (state, command) -> state: the same input and the same prior state give the same effect on every node. No clock, no random, no file or network read: time is the `at` field (section 5), numbers and ids come from state or from `proposalId` (section 4).
- Effects OUTSIDE the replicated state (starting a flow run, firing a queue event, a notification) are not done by `machine` and not by the pure apply. The tool decides per node whether it reacts (for example only the nodes in `targets`, or only the node that owns the work); which node does it is the tool's choice, not `machine`'s. Each such effect must be idempotent, keyed by `proposalId`, and is reported back as that node's outcome (`done`, `skipped`, `failed`).
- A node runs a command only through its own allow check where a program is launched (hard rule 3); a command is never authority.
- Registration is REFUSED, with the fix, for a handler that declares neither atomic state-plus-token writes nor dedupe by `proposalId` (section 3); so no command is ever held for a human decision.

## 3. Resume after a restart

`position()` returns an opaque token that `machine` defines (its content is not the tool's business). The tool stores the token WITH its own state in the SAME atomic write as the effect of the command. On restart `machine` reads it back and calls the handler only for commands after it.

| Tool | Crash between effect and token | Rule |
|---|---|---|
| Writes state and token atomically (required default) | cannot happen | the command is either fully applied or called again once |
| Cannot write atomically | effect written, token not: the handler is called again with the SAME `proposalId` | the tool dedupes by `proposalId`; a tool that can do neither cannot register its handler |

## 4. Numbers and ids (decided D-LOG-5, reversible)

- Sequence numbers (for example `KEY-n`) are assigned by the APPLIER from replicated state: `number = state.counter + 1`, a pure function of state in command order. A proposer never picks a number (two would collide).
- Task and comment ids are DERIVED from `proposalId` (hash of `proposalId` and a fixed label), not drawn at random: stable under retries, known to the submitter at `submit`, unique because `proposalId` is. The applier re-checks uniqueness: a duplicate id is refused deterministically as `skipped(duplicate id)`.

## 5. Time (decided D-LOG-5, reversible)

The proposer sets `at` on the command. Every accepting node checks at first accept that `|at - its clock| <= skew bound` (setting `log.skewBoundSeconds`, default proposed 120 s, following `distributed-mode.md` "Clocks" (line 161) [V]; a setting, not a code constant) and that `at` is not below the `at` of the previous accepted command. The tool therefore sees `at` as proposer time, bounded by every accepting node and increasing in command order. It is NOT a certified wall clock: a lease or timeout that relies on it must keep a tolerance of the skew bound.

## 6. Size and attachments

A command payload is opaque and at most 16 KiB before sealing (the whole signed message at most 32 KiB; `distributed-mode.md:69` [V]; `appMessage.ts:17,19` [V]). Larger content (attachments, a big request) travels BY REFERENCE (id and hash in the command, bytes outside the log): UNDESIGNED, out of scope here, open point O-5 in `ordered-log.md`. A tool whose commands may exceed 16 KiB (flow `dispatch.claim` carries its request) must fit the request in 16 KiB or wait for O-5.

## 7. Worked examples (alias commands, one path)

Same path for all: `submit`, accepted, handler on every node, `result(id)`. UNVERIFIED for flow, task and queue internals.

| Command (alias) | Applier effect on every node | Outside the replicated state |
|---|---|---|
| `@task new` | new task, number from the counter, id from `proposalId` | none |
| `@task update` | field change on the task | none |
| `@task claim` | first claim per task wins by command order; later ones `skipped(already claimed)` | the claimant reacts to its own claim |
| `@queue send` | the event enters the replicated queue state | local subscribers fire per node, idempotent on `proposalId` |
| `@flow worker.register` / `worker.unregister` | the registry changes | none |
| `@flow dispatch.claim` | first claim per `requestId` wins | the node that won, seen by comparing `self`, starts the run; other nodes do nothing |
| `@flow dispatch.release`, `dispatch.result` | state changes | none |

Flow-owner design as relayed (UNVERIFIED): pure appliers, time is a field set by the proposer, no clock or random in an applier, and the local daemon reacts to state and dedupes by `requestId`. This fits sections 2 to 5.

Command longer than the 60 s peer limit (MACH-267, `flow remote run --wait` is killed at 60 s today): submit the command, the target node starts the work outside the apply (section 2), `result(id)` is read later. Update then restart as one unit (MACH-268): one alias command whose expansion does both steps, or two commands in sequence; UNVERIFIED whether both are allowed aliases.

## 8. What `machine` keeps outside the tool contract

| Transport | Use | Guarantee |
|---|---|---|
| direct `machine send` (built, `cliAppMessage.ts:176` [V]) | inside `machine` (carrying commands before acceptance) and 1-1 admin needs | one recipient, outbox until the addressee's signed ack; no sequence, no replication |
| `machine remote` / `machine run` | 1-1 live on a peer | no sequence, no store-and-forward, fails when the peer is off, 60 s and 1 MiB (`distributed-mode.md:26` [V]) |
| ssh | outside `machine` | no machine authentication, no rights manifest |

A tool does NOT loop over peers with `send`, `run` or ssh to replicate anything; replication is `submit` only. `work-cluster-goal.md:9` ("switching transport is a configuration choice", `C:/Workspace_Tooling/_coordinator/.claude/docs/`) [V] is false for replicated state: there is no per-tool transport choice.

Store-and-forward before acceptance uses CARRIERS only, and only piece 1 is in scope now (the rest is deferred, `ordered-log.md` section 15; what piece 1 covers: UNVERIFIED here): kind `app-message` in `CarryStore`, checked by the ORIGIN machine key instead of the admin check (`checkCarriedDocument`, `carry.ts:93` [V]; origin-key variant not built). The relay inbox leg is out of scope (decision 74, not re-read, UNVERIFIED). Honest limit: a carrier is an online third machine; with every other machine off the command waits in the sender's outbox.
