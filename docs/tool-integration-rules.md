# Tool integration rules

Single source of truth for what a tool's commands must follow to go through `machine`. Keys are cited as-is (`CMD-1`, `NET-6`...). Mechanics: `.claude/specs/2026-12-25_ordered-log/tool-applier-contract.md` (applier), `wrapper-contract.md` and `awaited-call.md` (awaited call; wire: `docs/distribute-protocol.md`).

## Commands

| Key | Rule | Decision |
|---|---|---|
| CMD-1 | One typed command per operation. An operation inside an untyped stdin body is refused: the allow list cannot restrict it. | D-REMOVE-TASK-SERVE |
| CMD-2 | Alias commands are OS-independent and carry resolved values (typed values, never a path). | D-DISTRIBUTE-ALIAS |
| CMD-3 | Ordering exists only for `distribute`; it never reaches domain code. | D-TRANSPORTS |
| CMD-4 | Remote, ssh and distribute are not equivalent transports. | D-TRANSPORTS |
| CMD-5 | A tool applies each decided command once per node, in log order, as a pure function of (state, command). Ids and times come from the command; numbers (KEY-n) from the applier. | |
| CMD-6 | A tool guarantees a command runs once: idempotent on the event or proposal id (`MACHINE_LOG_PROPOSAL_ID`). | |
| CMD-7 | A tool whose command reads JSON on stdin ships `stdin.fields` in its `batch-allow` manifest (`allow-set-request.md`, "Manifest format"). Without it any JSON is accepted. A `text` field is data, never executed. | |

## Network

| Key | Rule | Decision |
|---|---|---|
| NET-1 | Quorum = strict majority of the AWAKE machines, never a fixed number; sleepers are not counted. The awaited call (DEL-4) waits for the same awake set, frozen at the first probe. | D-QUORUM-AWAKE |
| NET-2 | Admin actions (policy, aliases, rights, enrol) need no consensus; machine actions go through the quorum log. | D-ADMIN-NOCONSENSUS |
| NET-3 | A message for an off machine is stored in the network and delivered on wake. An awaited call does not wait for it: the machine is `pending-delivered-on-wake`. | D-STORE-FWD |
| NET-4 | Every machine holds the tasks. | D-TASKS-ALL |
| NET-5 | `machine run` triggers and returns; it never waits on a long command. | D-RUN-NOWAIT |
| NET-6 | No command through `machine` is long. Every distribute applier and every allowed command is short, bounded and tested with a time bound (pure state write: no daemon start, no network, no update check). A long job has its own async system (event, task or flow); the command only triggers it and returns at once, never `--detach`. A slow applier delays every awaiting caller, up to `log.awaitCeilingSeconds` (default 600), after which the machine is `unreachable`. | D-RUN-NOWAIT, D-MACHINE-CMD-SHORT, D-MACHINE-ASYNC |

`cmdTimeoutMs` (default 30000, `log-settings.json`) is only the safety bound: past it the applier is killed, the entry fails and the node is marked divergent.

## Delivery

| Key | Rule |
|---|---|
| DEL-3 | Acceptance is a real run across machines, never a unit test alone. Design starts with tests, including property tests over delivery orders. |
| DEL-4 | A tool that needs "executed everywhere" uses the awaited call of `@wadeck-app/machine-distribute-client` (`distribute()`); it never polls `result` and never loops over peers. `unreachable` means "unknown", not "not applied". Decision id D-AWAITED-CALL (not yet created in the spec). |

## Aliases

| Rule | Decision |
|---|---|
| An alias = node + the tool's global npm install bin + the plugin/apply command (e.g. `<@queue>`, `<@task>`, `<@flow-apply>`). No generated launcher script. | D-ALIAS-GLOBAL-INSTALL |
| Use stable paths. A path holding a version (Node version dir) goes stale at the next upgrade. | |
| When an install path changes, the only consequence is re-signing the alias; no compensating mechanism (no launcher, no rewrite hook). | D-ALIAS-REINSTALL |
| Each node resolves `<@name>` with its own signed alias table and checks the expanded line against its own allow list (same code as `machine run`). Install the same entries on every node, or state diverges. | |
| Group alias, entry and message-right changes into one `machine admin allow-set-all` (one passphrase). Keeping old aliases is rejected. | D-ONE-SIGNATURE |

## Applier contract (summary)

| Item | Value |
|---|---|
| Exit codes | `0` done, `10` refused, `75` unsupported, other = failed (sets the divergent marker; cleared only by `machine distribute status --acknowledge`; a failed entry is never replayed) |
| Env | `MACHINE_LOG_INDEX`, `MACHINE_LOG_PROPOSAL_ID`, `MACHINE_LOG_AT`, `MACHINE_LOG_ORIGIN`, `MACHINE_LOG_PROPOSER`, `MACHINE_LOG_SELF`, `MACHINE_LOG_CATCHUP` (`1` = replay/catch-up: no outside effect that is not idempotent) |
| First stderr line | on exit `10` it is the `reason` of the refusal (on a failure it is part of it); it is reported to the origin machine and returned to the SDK caller (bounded by `log.awaitMaxReasonChars`, default 200). It must NEVER contain a secret. |
| Stdin | the replicated body, if any (size limited per allow entry) |
| Outside effects | chosen per node, idempotent on `MACHINE_LOG_PROPOSAL_ID`; `self == origin` is NOT a safe emit-once test |
