# Messages to actors (MACH-331)

Status: DRAFT v5, waiting for the user's validation.

User, 2026-12-29 (relayed by task-owner): messages are the commands of today with a non-null actor, same allow pattern, nothing new; the tool's plugin ships ready patterns meant to be permanent. This replaces the typed, per-actor signed schema of v1.

User, 2026-12-29 (direct): open or unstructured stdin stays acceptable; the A/B samples must also show what structured payloads look like. He then picked the "Allowed fields" column (variant 3), cap of 4 fields, monospace.

## Design

| Topic | Decision |
|---|---|
| Message | A command line, plus `actor`, plus an optional stdin payload (JSON or text) |
| Allowing | Existing allow entries: exact or typed template, "How long?", stdin rule. No new lifetime concept |
| Plugin patterns | Existing manifest of `machine batch-allow` (`allow-set-request.md`), one signature for the set |
| Actor definition (name, start command) | New: admin-signed, like a command alias. It runs code |
| Deadline, attempts bound, keep-alive (default 0) | Local per-actor settings, unsigned |
| Queue | One per actor per machine, serial; the global log cursor never waits for an actor |
| Failure | `failed` or bound reached blocks the queue until retry or skip; `unavailable` keeps the head, redelivered on events only |
| Actor not defined or command not allowed | Queue blocked with the reason, delivered after the signature |

## What `machine` checks

The command against its entry; the payload's size, characters and JSON well-formedness.

Optional per entry (P2): a closed field list, signed with the entry and checked on the receiving machine before delivery. Types: `enum`, `int` (min, max), `name`, `uuid`, `hexid`, `duration`, `port`, `text` (max length), `list` of objects (max items). Unknown, duplicate or missing required key: refused with the key named. Only for `json`; an entry without a list stays open. A bounded `text` field still carries any sentence: an actor must never execute it.

## Protocol, child process (stdin/stdout, one JSON per line)

```json
{"v":1,"id":"<proposalId>","index":1,"actor":"task","command":"task create","stdin":"{...}","at":0,"author":"<machine uuid>","attempt":1,"redelivery":false,"catchup":false}
```

```json
{"v":1,"claim":"<id>"}
{"v":1,"done":"<id>","result":"applied|refused|failed|unavailable|ignored","reason":"..."}
```

stdout carries the protocol only; logs go to stderr. Exit or deadline before `done`: redelivery. stdin is closed when the queue is empty.

## Awaited call

Per-machine states added: `blocked` (failed id and reason, not final) and `ignored`.

## Phases

| # | Content | Needs |
|---|---|---|
| P1 | Actor delivery: queue state machine (`machine-core`, TDD), daemon queues and child delivery, `distribute status/retry/skip`, signed actor definition, `actor` on entries and manifest | this plan; the user's signature for the definition |
| P2 | Field lists: check in `machine-core`, on entries and manifest, shown on the real Requests rows (column picked) | P1 |
| P3 | SDK `send`, `blocked`/`ignored`, publish | the user's OK on API and package names (MACH-313) |
| P4 | HTTP contact (queue) | open: how `machine` authenticates to the other daemon |

## P1 state

Built (CLI, daemon, web signer). The page and the extension window show the actor and its start command before signing; actor set entries are tickable.

- Actor definitions are created and changed with the CLI only (`machine admin actor set`); the page keeps and shows them.
- A signer extension older than this refuses a policy that holds them: update it.
- Real-run check: `machine admin actor test-setup <machine>... [--remove]` defines actor `machine-test` and allows `test message`, one passphrase for all machines. Its start command `machine:test-actor` is reserved: the daemon runs the built-in test actor with its own node.
- That command builds on a pending policy (new version = installed + 1 with the pending content). A machine it cannot read is not signed.

## P3 state (MACH-334)

Built: `distribute(..., { actor })`, `actorQueues()`, per-machine `blocked` / `unavailable` / `ignored`, `blockedOn`, `self`. The name is the `actor` option of `distribute`, not `send`. Details: `docs/distribute-protocol.md`, "Actor messages".

## Limits

- 64 KiB of stdin works (MACH-335): sizes and mixed-version behaviour in `docs/tool-integration-rules.md` "Actors", bounds in threat T-172. Catch-up sends a large entry alone on its page (`log.pageBytes` 12000).
- Manifest: 50 entries, 512 printable ASCII characters per entry, no free-text type: free text goes in the stdin payload. A field list needs its own manifest key.
- Payloads refuse raw tabs and carriage returns; inside JSON strings they travel escaped.
- A machine without this version records an actor entry as failed and never applies it: update all machines first.
